import { useEffect, useRef } from 'react';
import type { ParticleEffect } from '../types';

interface ParticleCanvasProps {
  effect: ParticleEffect;
  burstKey: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  decay: number;
  gravity: number;
}

const PALETTES: Record<Exclude<ParticleEffect, 'NONE'>, string[]> = {
  SPARKLES: ['#fde047', '#f59e0b', '#ffffff', '#fef08a'],
  CONFETTI: ['#f59e0b', '#3b82f6', '#ec4899', '#10b981', '#8b5cf6'],
  GOLD_RAIN: ['#fbbf24', '#f59e0b', '#d97706', '#fde68a'],
  FIREWORKS: ['#ef4444', '#f59e0b', '#38bdf8', '#a855f7', '#22c55e'],
  AURA: ['#c084fc', '#a855f7', '#f472b6', '#fde047'],
};

export function ParticleCanvas({ effect, burstKey }: ParticleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (burstKey === 0 || effect === 'NONE') return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const palette = PALETTES[effect];
    const count = effect === 'FIREWORKS' ? 110 : 75;
    const particles: Particle[] = [];

    for (let i = 0; i < count; i += 1) {
      const isRain = effect === 'GOLD_RAIN';
      const angle = Math.random() * Math.PI * 2;
      const speed = isRain ? 1 + Math.random() * 4 : 3 + Math.random() * 9;
      particles.push({
        x: isRain ? Math.random() * canvas.width : canvas.width * (0.3 + Math.random() * 0.4),
        y: isRain ? -10 - Math.random() * 80 : canvas.height * 0.45,
        vx: isRain ? (Math.random() - 0.5) * 1.5 : Math.cos(angle) * speed,
        vy: isRain ? 3 + Math.random() * 5 : Math.sin(angle) * speed - 3,
        size: 4 + Math.random() * 5,
        color: palette[i % palette.length],
        alpha: 1,
        decay: 0.011 + Math.random() * 0.01,
        gravity: isRain ? 0.08 : 0.18,
      });
    }

    let rafId = 0;
    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = 0;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += p.gravity;
        p.alpha -= p.decay;
        if (p.alpha > 0) {
          alive += 1;
          ctx.globalAlpha = Math.max(0, p.alpha);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          if (effect === 'CONFETTI') {
            ctx.fillRect(p.x, p.y, p.size, p.size * 0.6);
          } else {
            ctx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.globalAlpha = 1;
      if (alive > 0) {
        rafId = requestAnimationFrame(render);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [effect, burstKey]);

  if (burstKey === 0 || effect === 'NONE') return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 9999,
      }}
    />
  );
}
