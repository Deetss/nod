import { useEffect, useRef, useState } from 'react';
import { DEFAULT_AGENT, type OrcaDispatchRequest } from '../../shared/orca';
import { resolveAgent } from '../../shared/orca-agents';
import type { TargetOption } from '../../shared/orca-bots';
import { ModelFields, refreshOrcaModels, useModelChoice, useOrcaModels } from './ModelFields';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;

const fallbackAgent = (agents: readonly string[], preferred?: string): string =>
  preferred && agents.includes(preferred) ? preferred : agents.includes(DEFAULT_AGENT) ? DEFAULT_AGENT : (agents[0] ?? DEFAULT_AGENT);

/**
 * Agent, model and worktree name for an Orca dispatch, starting on the agent last dispatched with.
 * When `agents` changes (another host), a choice that host lacks moves to its current id or the default.
 */
export function useDispatchFields(agents: readonly string[], initialName: string, preferred?: string) {
  const [agent, setAgentRaw] = useState(() => fallbackAgent(agents, preferred));
  useEffect(() => {
    if (agents.length === 0 || agents.includes(agent)) return;
    setAgentRaw(resolveAgent(agent, agents) ?? fallbackAgent(agents, preferred));
  }, [agents, agent, preferred]);
  const models = useOrcaModels();
  const agentTouched = useRef(false);
  useEffect(() => {
    const last = models?.lastAgent;
    if (last && !agentTouched.current && agents.includes(last)) setAgentRaw(last);
  }, [models?.lastAgent, agents]);
  const m = useModelChoice(agent, models);
  const [name, setName] = useState(initialName);
  const nameOk = NAME_RE.test(name);
  const setAgent = (a: string): void => {
    agentTouched.current = true;
    setAgentRaw(a);
  };
  /** The request fields beside the branch and prompt. Forgets the cached catalog so the next dialog reads this choice. */
  const request = (): Pick<OrcaDispatchRequest, 'agent' | 'name' | 'model' | 'effort'> => {
    refreshOrcaModels();
    return { agent, name, model: m.choice.model, ...(m.choice.effort ? { effort: m.choice.effort } : {}) };
  };
  return { agent, setAgent, m, name, setName, nameOk, valid: nameOk && m.choice.valid, request };
}

export type DispatchFieldsState = ReturnType<typeof useDispatchFields>;

interface Props {
  f: DispatchFieldsState;
  agents: readonly string[];
  /** Agent and Worktree name side by side above Model, as in Dispatch all. */
  paired?: boolean;
  disabled?: boolean;
  /** Reusing an existing worktree, so there is no name to give. Unpaired layout only. */
  hideName?: boolean;
  /** The select's text per agent id; the id itself when absent. */
  labels?: ReadonlyMap<string, string>;
  /** Orca bots offered as a second group. Picking one hands the work to it, so model and name hide. Unpaired layout only. */
  bots?: readonly TargetOption[];
  /** The picked bot's key, or undefined while an agent is picked. */
  bot?: string;
  onBot?: (key: string | undefined) => void;
  /** A short line under the select: why the agents or bots are not Orca's live list. */
  note?: string;
}

const BOT_PREFIX = 'bot:';

/** The Agent select, Model and Effort, and the Worktree name input of the dispatch dialogs. */
export function DispatchFields({ f, agents, paired, disabled, hideName, labels, bots = [], bot, onBot, note }: Props) {
  const pick = (value: string): void => {
    if (value.startsWith(BOT_PREFIX)) {
      onBot?.(value.slice(BOT_PREFIX.length));
      return;
    }
    onBot?.(undefined);
    f.setAgent(value);
  };
  const agentOptions = agents.map((a) => (
    <option key={a} value={a}>
      {labels?.get(a) ?? a}
    </option>
  ));
  const withBots = bots.length > 0 && !paired;
  const agent = (
    <>
      <label className="field-label" htmlFor="dp-agent">
        Agent
      </label>
      <select id="dp-agent" value={bot ? `${BOT_PREFIX}${bot}` : f.agent} disabled={disabled} onChange={(e) => pick(e.target.value)}>
        {withBots ? <optgroup label="Agents">{agentOptions}</optgroup> : agentOptions}
        {withBots ? (
          <optgroup label="Orca bots">
            {bots.map((o) => (
              <option key={o.key} value={`${BOT_PREFIX}${o.key}`} title={o.hint}>
                {o.paused ? `${o.label} (paused)` : o.label}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      {note ? <span className="muted small">{note}</span> : null}
    </>
  );
  const name = (
    <>
      <label className="field-label" htmlFor="dp-name">
        Worktree name
      </label>
      <input id="dp-name" className={paired ? 'mono' : undefined} value={f.name} readOnly={disabled} aria-invalid={!f.nameOk} onChange={(e) => f.setName(e.target.value)} />
    </>
  );
  const nameNote = f.nameOk ? null : <span className="muted small">Lower-case letters, digits and dashes, up to 61 characters.</span>;
  if (!paired) {
    return (
      <>
        {agent}
        {bot ? null : <ModelFields agent={f.agent} m={f.m} />}
        {hideName || bot ? null : name}
        {hideName || bot ? null : nameNote}
      </>
    );
  }
  return (
    <>
      <div className="dp-model-row">
        <div>{agent}</div>
        <div>{name}</div>
      </div>
      {nameNote}
      <ModelFields agent={f.agent} m={f.m} />
    </>
  );
}
