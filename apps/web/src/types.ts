export type PlatformRole = 'USER' | 'SUPER_ADMIN';
export type WorkspaceType = 'COUPLE' | 'INSTITUTION';
export type WorkspaceStatus = 'PENDING_PAIRING' | 'ACTIVE' | 'SUSPENDED';
export type MemberRole = 'COUPLE_PARTNER' | 'INSTITUTION_ADMIN' | 'TEACHER' | 'STUDENT';
export type MemberStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED';

export type GoalDifficulty = 'COMMON' | 'MEDIUM' | 'HARD';
export type RewardRarity = 'COMMON' | 'RARE' | 'EPIC' | 'LEGENDARY' | 'MYTHIC';
export type ParticleEffect = 'NONE' | 'SPARKLES' | 'CONFETTI' | 'GOLD_RAIN' | 'FIREWORKS' | 'AURA';

export interface ContactLinks {
  instagram?: string;
  facebook?: string;
  website?: string;
  whatsapp?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  platformRole: PlatformRole;
  avatarUrl?: string | null;
  contactLinks?: ContactLinks;
  soundEnabled?: boolean;
}

export interface WorkspaceSummary {
  id: string;
  type: WorkspaceType;
  name: string;
  status: WorkspaceStatus;
  inviteCode: string;
  createdAt: string;
  activeMembersCount: number;
  membership: {
    id: string;
    role: MemberRole;
    status: MemberStatus;
    coinBalance: number;
  };
}

export interface WorkspaceMember {
  id: string;
  userId: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  contactLinks?: ContactLinks;
  role: MemberRole;
  status: MemberStatus;
  coinBalance: number;
  createdAt: string;
}

export interface GroupItem {
  id: string;
  kind: 'COURSE' | 'WORKSHOP' | 'SUBJECT' | 'EVENT';
  name: string;
  description: string;
  joinCode: string;
  isActive: boolean;
  studentsCount?: number;
  createdAt: string;
}

export interface WorkspaceDetail {
  id: string;
  type: WorkspaceType;
  name: string;
  status: WorkspaceStatus;
  inviteCode: string;
  myMembership: {
    id: string;
    role: MemberRole;
    status: MemberStatus;
    coinBalance: number;
  } | null;
  members: WorkspaceMember[];
  groups: GroupItem[];
}

export type QuizQuestion =
  | {
      id: string;
      kind: 'MULTIPLE_CHOICE';
      prompt: string;
      points: number;
      options: string[];
      correctOptionIndex?: number;
      explanation?: string;
    }
  | {
      id: string;
      kind: 'TRUE_FALSE';
      prompt: string;
      points: number;
      correctBoolean?: boolean;
      explanation?: string;
    }
  | {
      id: string;
      kind: 'OPEN_TEXT';
      prompt: string;
      points: number;
      expectedAnswer?: string;
      explanation?: string;
    };

export interface QuizPayload {
  passingScore?: number | null;
  minPassPercent?: number | null;
  sourceMeta?: {
    provider: 'MANUAL' | 'AI' | 'NOTEBOOK_LM';
    sourceRef?: string;
  } | null;
  questions: QuizQuestion[];
}

export interface TimeQuestItem {
  id: string;
  title: string;
  kind: 'CHECKLIST' | 'TIMER' | 'EVIDENCE' | 'QUIZ' | 'LIVE_TEST';
  durationSeconds?: number | null;
  minPassPercent?: number | null;
  quizPayload?: QuizPayload | null;
}

export interface LiveCheckEntry {
  status: 'WAITING' | 'APPROVED' | 'REJECTED';
  note?: string | null;
  reviewedByName?: string | null;
  updatedAt: string;
}

export interface TimeQuestLiveState {
  currentItemId: string | null;
  currentPhaseIndex: number;
  completedItemIds: string[];
  activeTimerItemId: string | null;
  activeTimerEndsAt: string | null;
  liveCheckStatus: Record<string, LiveCheckEntry>;
  updatedAt: string;
}

export interface LiveTimeQuestSession {
  sessionId: string;
  goalId: string;
  goalTitle: string;
  goalDifficulty: GoalDifficulty;
  rewardCoins: number;
  createdByMemberId: string;
  participantMemberId: string;
  participantName: string;
  participantAvatarUrl: string | null;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'STOPPED';
  startedAt: string;
  endedAt: string | null;
  elapsedSeconds: number;
  failReason: string | null;
  canEvaluateLive: boolean;
  questPayload: QuestPayload | null;
  liveState: TimeQuestLiveState;
}

export interface QuestPayload {
  sequential?: boolean;
  strictFocus: boolean;
  graceSeconds: number;
  items: TimeQuestItem[];
}

export interface GoalItem {
  id: string;
  workspaceId: string;
  groupId: string | null;
  groupName: string | null;
  createdByMemberId: string;
  creatorName: string;
  title: string;
  description: string;
  type: 'TASK' | 'CHALLENGE' | 'QUIZ' | 'PARTICIPATION' | 'TIME_QUEST';
  difficulty: GoalDifficulty;
  rewardCoins: number;
  isRepeatable: boolean;
  autoVerify: boolean;
  dueDate: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  quizPayload: QuizPayload | null;
  questPayload: QuestPayload | null;
  createdAt: string;
}

export interface QuizAnswer {
  questionId: string;
  selectedOptionIndex?: number;
  selectedBoolean?: boolean;
  textAnswer?: string;
}

export interface SubmissionItem {
  id: string;
  goalId: string;
  goalTitle: string;
  goalType: string;
  rewardCoins: number;
  memberId: string;
  submitterName: string;
  submitterEmail: string;
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
  evidenceText: string | null;
  answersPayload: QuizAnswer[] | null;
  suggestedScore: number | null;
  finalScore: number | null;
  coinsAwarded: number;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  canReview: boolean;
  quizReview: {
    quizPayload: QuizPayload;
    evaluation: {
      suggestedScore: number;
      maxScore: number;
      breakdown: Array<{
        questionId: string;
        kind: string;
        pointsPossible: number;
        suggestedPoints: number | null;
        isExactMatch: boolean | null;
      }>;
    } | null;
  } | null;
}

export interface RewardItem {
  id: string;
  workspaceId: string;
  groupId: string | null;
  groupName: string | null;
  createdByMemberId: string;
  creatorName: string;
  title: string;
  description: string;
  costCoins: number;
  stock: number | null;
  rarity: RewardRarity;
  logoUrl: string | null;
  bannerUrl: string | null;
  particleEffect: ParticleEffect;
  isActive: boolean;
  createdAt: string;
}

export interface RedemptionItem {
  id: string;
  rewardId: string;
  rewardTitle: string;
  memberId: string;
  redeemerName: string;
  redeemerEmail: string;
  costCoinsSnapshot: number;
  status: 'PENDING_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  note: string | null;
  redeemedAt: string;
  resolvedAt: string | null;
  canManage: boolean;
}

export interface CoinTransaction {
  id: string;
  memberId: string;
  memberName: string;
  amount: number;
  balanceAfter: number;
  type: string;
  description: string;
  createdAt: string;
}

export interface InstitutionAdminSummary {
  id: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
  inviteCode: string;
  createdAt: string;
  activeMembers: number;
  pendingApprovals: number;
  groupsCount: number;
}

export interface NotificationItem {
  id: string;
  workspaceId: string | null;
  type: string;
  title: string;
  body: string;
  payload: Record<string, unknown> | null;
  isRead: boolean;
  createdAt: string;
}
