import { useEffect, useMemo, useState } from 'react';
import { agentList, botChoices, type AgentList, type AgentsResponse, type BotChoices } from '../../shared/orca-agents';
import type { BotsResponse } from '../../shared/orca-bots';
import { api } from '../api';

const failed = (e: unknown, what: string): string => (e instanceof Error && e.message ? e.message.replace(/[^.!?]$/, '$&.') : what);

/** The agents Orca detects on `host`, read again when the host changes. */
export function useHostAgents(host: string, saved: readonly string[]): AgentList {
  const [res, setRes] = useState<AgentsResponse>();
  useEffect(() => {
    let live = true;
    setRes(undefined);
    api
      .orcaAgents(host)
      .then((r) => live && setRes(r))
      .catch((e: unknown) => live && setRes({ ok: false, host, message: failed(e, 'Request failed.') }));
    return () => {
      live = false;
    };
  }, [host]);
  return useMemo(() => agentList(res, saved), [res, saved]);
}

/** The Orca bots a dispatch can hand to. `on` false skips the read and offers none. */
export function useOrcaBotChoices(on: boolean): BotChoices {
  const [res, setRes] = useState<BotsResponse>();
  useEffect(() => {
    if (!on) return;
    let live = true;
    api
      .orcaBots()
      .then((r) => live && setRes(r))
      .catch((e: unknown) => live && setRes({ ok: false, message: failed(e, 'Could not ask Orca for its bots.') }));
    return () => {
      live = false;
    };
  }, [on]);
  return useMemo(() => botChoices(on ? res : undefined), [on, res]);
}
