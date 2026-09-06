export type Role = 'operator' | 'designer' | 'reviewer' | 'admin';

export interface Member {
  id: string;
  username: string;
  isActive: boolean;
  revision: number;
  roles: Role[];
  createdAt: string;
}

export interface MemberPage {
  items: Member[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface MemberUpdate {
  revision: number;
  roles?: Role[];
  isActive?: boolean;
}

export interface Invitation {
  id: string;
  roles: Role[];
  expiresAt: string;
  revokedAt: string | null;
  usedAt: string | null;
  createdAt: string;
  createdById: string;
}

export interface InvitationList { items: Invitation[]; page: number; pageSize: number; hasMore: boolean }
export interface InvitationInput { roles: Role[]; expiresInHours: number }
export interface CreatedInvitation { invitation: Invitation; token: string }
export interface InvitationPreview { roles: Role[]; expiresAt: string }
export interface InvitationAcceptance { token: string; username: string; password: string }
export interface InvitationSession {
  token: string;
  adminToken?: string;
  username: string;
  isAdmin: boolean;
  roles: Role[];
  userId: string;
}
