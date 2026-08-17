export type PassportAvatarId = "lorelei-girl" | "lorelei-boy" | "lorelei-random";

export interface PassportAvatarOption {
  id: PassportAvatarId;
  label: string;
  src: string;
  sourceUrl: string;
  license: string;
  variationParams?: Readonly<Record<string, string | readonly string[]>>;
}

export interface PassportProfileStats {
  starsVisited: number;
  topicsExplored: number;
  teachBacks: number;
  connectionsRepaired: number;
}

export type PassportProfileSource = "learner" | "illustrative-replay";

export type PassportMilestoneState = "complete" | "next" | "locked";

export interface PassportMilestone {
  id: string;
  title: string;
  detail: string;
  state: PassportMilestoneState;
  source: string;
}

export type PassportStarState = "visited" | "next" | "locked";

export interface PassportStar {
  id: string;
  label: string;
  detail: string;
  state: PassportStarState;
  x: number;
  y: number;
}

export interface PassportProfile {
  profileId: string;
  source: PassportProfileSource;
  displayName: string;
  handle: string;
  descriptor: string;
  shareDescription: string;
  avatarOptions: PassportAvatarOption[];
  selectedAvatarId: PassportAvatarId;
  stats: PassportProfileStats;
  topics: string[];
  milestones: PassportMilestone[];
  stars: PassportStar[];
  nextUnlock: string;
}
