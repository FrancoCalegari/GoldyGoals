import { useEffect, useRef } from 'react';
import { getStoredTokens } from '../api';
import { playSound } from './sound';

export interface LiveEvent {
  id: string;
  workspaceId: string | null;
  type: string;
  title: string;
  body: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

const EVENT_TYPES = [
  'GOAL_CREATED',
  'REWARD_CREATED',
  'COINS_RECEIVED',
  'SUBMISSION_CREATED',
  'SUBMISSION_REVIEWED',
  'REDEMPTION_CREATED',
  'REDEMPTION_UPDATED',
  'MEMBERSHIP_UPDATED',
  'TIME_QUEST_LIVE_UPDATE',
] as const;

export function useRealtimeEvents(enabled: boolean, onEvent: (event: LiveEvent) => void): void {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;

    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      const { accessToken } = getStoredTokens();
      if (!accessToken) return;

      es = new EventSource(`/api/v1/events/stream?token=${encodeURIComponent(accessToken)}`);

      const handler = (raw: MessageEvent) => {
        try {
          const parsed = JSON.parse(raw.data as string) as LiveEvent;
          if (parsed.type === 'COINS_RECEIVED') playSound('coin_received');
          else if (parsed.type === 'GOAL_CREATED') playSound('new_goal');
          else if (parsed.type === 'REWARD_CREATED') playSound('new_reward');
          else if (parsed.type === 'TIME_QUEST_LIVE_UPDATE') {
            if (parsed.payload?.liveCheckRequested) playSound('notification');
            else if (parsed.payload?.liveDecision === 'APPROVED') playSound('coin_received');
            else if (parsed.payload?.liveDecision === 'REJECTED') playSound('quest_fail');
          } else playSound('notification');

          onEventRef.current(parsed);
        } catch {
          // ignore malformed payload
        }
      };

      for (const evtType of EVENT_TYPES) {
        es.addEventListener(evtType, handler as EventListener);
      }

      es.onerror = () => {
        es?.close();
        es = null;
        if (!closed && reconnectTimer === null) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, 4000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [enabled]);
}
