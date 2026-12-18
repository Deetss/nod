import type { OrcaInfo } from '../../shared/orca';
import { api } from '../api';
import { useRevisit } from '../hooks';
import { useRemote, type Remote } from '../useRemote';

/**
 * Whether Orca runs and which repos it has. Read again when the window comes back, so a
 * reading taken while Orca was down does not hide Dispatch until the page reloads.
 */
export function useOrcaInfo(): Remote<OrcaInfo> {
  const remote = useRemote('orca', () => api.orca());
  useRevisit(remote.reload);
  return remote;
}
