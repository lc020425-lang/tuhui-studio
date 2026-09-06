import { JoinInvitation } from '../features/identity/JoinInvitation';

/** Public route: Main should mount /join outside every authentication guard. */
export function JoinPage() {
  return <JoinInvitation />;
}
