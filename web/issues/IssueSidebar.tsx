import type { IssueDetail } from '../../shared/issue-types';
import { isProjectStatus, type ProjectStatus } from '../../shared/project-status';
import { bot, projectStatuses, statusOption } from '../org-settings';
import { useDensityValue } from '../density';
import { Btn, Chevron, KeyCap } from '../ui';
import { botHeld } from '../../shared/bot';
import { type Emphasis } from './bot-card';
import { Dropdown } from './Dropdown';
import { assignMe } from './issue-utils';
import { Avatar, Card, LabelChip, PrIcon, StatusChip } from './parts';
import { repoLabel } from '../repo-label';
import { useIssueSessions } from '../orca/OrcaContext';
import { DispatchModeSwitch, BotSelect } from '../orca/DispatchMode';
import type { TargetOption } from '../../shared/orca-bots';
import { MenuButton, MenuItem } from '../MenuButton';

interface CardsProps {
  detail: IssueDetail;
  disabled: boolean;
  onUnassign: (login: string) => void;
  onLabels: () => void;
  onAssign: () => void;
  onAssignMe: () => void;
  viewer: string | undefined;
  onMilestone: () => void;
  onOpenPr: (repo: string, number: number) => void;
  onOpenGithub: () => void;
  /** Borderless sidebar sections instead of cards (comfortable density only). */
  flat?: boolean;
  /** Project status controls; absent or disabled hides the Status card. */
  status?: {
    enabled: boolean;
    onSet: (status: ProjectStatus) => void;
    onStart: () => void;
    onStop: () => void;
  };
}

/** Status row: current chip, a dropdown of all five options, Start work and Stop work. */
function StatusCard(p: CardsProps) {
  const s = p.status;
  if (!s?.enabled) return null;
  const current = p.detail.summary.status ?? statusOption('backlog');
  return (
    <Card title="Status" hint={<><KeyCap>s</KeyCap> set</>}>
      <div className="status-row">
        <StatusChip status={current} />
        <Dropdown
          label="Change"
          shortLabel="Change"
          narrow
          active={false}
          value={current}
          options={projectStatuses().map((o) => ({ value: o, label: o }))}
          onChange={(v) => isProjectStatus(v, projectStatuses()) && s.onSet(v)}
        />
        {current === statusOption('inProgress') ? (
          <Btn keyHint="S" disabled={p.disabled} onClick={s.onStop}>
            Stop work
          </Btn>
        ) : (
          <Btn keyHint="S" disabled={p.disabled} onClick={s.onStart}>
            Start work
          </Btn>
        )}
      </div>
    </Card>
  );
}

/** The metadata cards. The sidebar and the narrow metadata sheet both show these. */
export function MetadataCards(p: CardsProps) {
  const d = p.detail;
  const me = assignMe(d.assignees, p.viewer);
  const flat = useDensityValue() === 'comfortable' && p.flat === true;
  if (flat) return <FlatCards {...p} />;
  return (
    <>
      <StatusCard {...p} />
      <Card title="Assignees" hint={<><KeyCap>a</KeyCap> choose</>}>
        {d.assignees.length === 0 ? (
          <span className="muted">No one assigned</span>
        ) : (
          d.assignees.map((a) => (
            <div className="person-row" key={a.login}>
              <Avatar login={a.login} url={a.avatarUrl} />
              <span>{a.login}</span>
              <button
                type="button"
                className="link-btn"
                disabled={p.disabled}
                onClick={() => p.onUnassign(a.login)}
              >
                unassign
              </button>
            </div>
          ))
        )}
        <div className="assign-actions">
          <Btn keyHint="A" disabled={p.disabled || !me.enabled} onClick={p.onAssignMe}>
            {me.label}
          </Btn>
          <Btn keyHint="a" disabled={p.disabled} onClick={p.onAssign}>
            Choose…
          </Btn>
        </div>
      </Card>
      <Card title="Labels" hint={<><KeyCap>l</KeyCap> open picker</>}>
        <div className="chip-row">
          {d.summary.labels.map((l) => (
            <LabelChip key={l.name} label={l} />
          ))}
          <button type="button" className="link-btn muted" disabled={p.disabled} onClick={p.onLabels}>
            + add / remove
          </button>
        </div>
      </Card>
      <Card title="Milestone" hint={<><KeyCap>m</KeyCap> set / clear</>}>
        <div className="milestone-row">
          <span>{d.milestone ?? <em className="muted">No milestone</em>}</span>
          <button type="button" className="btn" disabled={p.disabled} onClick={p.onMilestone}>
            Change <Chevron open size={14} />
          </button>
        </div>
      </Card>
      <Card
        title="Linked PRs"
        count={d.linkedPrs.length}
        hint={<><KeyCap>Enter</KeyCap> open in PR view</>}
      >
        {d.linkedPrs.length === 0 ? <span className="muted">No linked PRs</span> : null}
        {d.linkedPrs.map((pr) => (
          <button
            type="button"
            className="pr-link"
            key={`${pr.repo}#${pr.number}`}
            onClick={() => p.onOpenPr(pr.repo, pr.number)}
          >
            <span className="pr-link-l1">
              <PrIcon />
              <strong>
                {repoLabel(pr.repo)} #{pr.number}
              </strong>
              {pr.isDraft ? <span className="draft-pill">draft</span> : null}
            </span>
            <span className="mono muted small">{pr.headRef}</span>
            <span className="muted small">Closes #{d.summary.number} when merged</span>
          </button>
        ))}
      </Card>
      <Card title="Participants" count={d.participants.length}>
        <div className="people-wrap">
          {d.participants.map((a) => (
            <span className="person" key={a.login}>
              <Avatar login={a.login} url={a.avatarUrl} />
              {a.login}
            </span>
          ))}
        </div>
      </Card>
      <Card title="Repo" hint={<><KeyCap>O</KeyCap> open on GitHub</>}>
        <button type="button" className="link-btn plain" onClick={p.onOpenGithub}>
          {repoLabel(d.summary.repo)}
        </button>
      </Card>
    </>
  );
}

interface ActionsProps {
  disabled: boolean;
  closed: boolean;
  onComment: () => void;
  onEditTitle: () => void;
  onClose: (reason: 'COMPLETED' | 'NOT_PLANNED') => void;
  onReopen: () => void;
  onNew: () => void;
  /**
   * Absent hides the button (Orca not installed). `reason` disables it and shows as its title.
   * `pending` keeps the button in place, disabled, while Orca availability loads.
   */
  /** `live` names the issue when a session already works on it: the button goes dashed with a note. */
  dispatch?: { reason?: string; pending?: boolean; live?: number; onClick: () => void };
  /** Issues only. `held` is true when the issue already has the bot label. */
  bot?: { held: boolean; onClick: () => void };
  /** Shown while the bot is off: opens Settings on the Bot pane. */
  onSetupBot?: () => void;
  /** Which existing buttons take the primary style for the bot's verdict. */
  emphasis?: Emphasis;
  /** Dispatch mode: 'worker' or 'bot'. Remembered per browser. */
  dispatchMode?: 'worker' | 'bot';
  /** Callback when dispatch mode changes. */
  onMode?: (mode: 'worker' | 'bot') => void;
  /** Available bot options, loaded when mode is 'bot'. */
  botOptions?: readonly TargetOption[];
  /** Key of the currently picked bot. */
  botKey?: string;
  /** Set the picked bot key. */
  onPick?: (key: string) => void;
  /** Whether bots are available for picking. */
  botsAvailable?: boolean;
  /** Whether the dispatch is busy (fields locked). */
  busy?: boolean;
  /** Copy prompt action. */
  copyPrompt?: () => void;
  /** Whether copy button should be shown. */
  copyAvailable?: boolean;
  /** Live Orca session id, shown as a note. */
  liveSession?: number;
}

interface EditLinkProps {
  disabled?: boolean;
  onClick: () => void;
  children?: string;
}

function EditLink({ disabled, onClick, children = 'Edit' }: EditLinkProps) {
  return (
    <button type="button" className="link-btn" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

/** One rail section: a 12px uppercase label, an optional Edit link, then the value (r2-spec 3.4). */
function RailSection({ title, edit, children }: { title: string; edit?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rail-sec">
      <h2 className="rail-h">
        {title}
        {edit ? <span className="rail-edit">{edit}</span> : null}
      </h2>
      <div className="rail-v">{children}</div>
    </section>
  );
}

const STATUS_GLYPH = (status: string): string =>
  status === statusOption('inProgress') ? '◐' : status === statusOption('done') ? '✓' : '○';

/** Layout A property rail: Status, Assignees, Labels, Milestone, Linked PR and Orca. No duplicate buttons. */
function FlatCards(p: CardsProps) {
  const d = p.detail;
  const sessions = useIssueSessions(d.summary.id);
  const s = p.status;
  const current = d.summary.status ?? statusOption('backlog');
  return (
    <>
      {s?.enabled ? (
        <RailSection title="Status">
          <span className={`rail-status${current === statusOption('inProgress') ? ' is-progress' : ''}`}>
            <span aria-hidden="true">{STATUS_GLYPH(current)}</span>
            <Dropdown
              label={current}
              shortLabel={current}
              narrow={false}
              active={false}
              value={current}
              options={projectStatuses().map((o) => ({ value: o, label: o }))}
              onChange={(v) => isProjectStatus(v, projectStatuses()) && s.onSet(v)}
            />
          </span>
        </RailSection>
      ) : null}
      <RailSection title="Assignees" edit={<EditLink disabled={p.disabled} onClick={p.onAssign} />}>
        {d.assignees.length === 0 ? <span className="muted">No one assigned</span> : d.assignees.map((a) => (a.login === p.viewer ? 'you' : a.login)).join(', ')}
      </RailSection>
      <RailSection title="Labels" edit={<EditLink disabled={p.disabled} onClick={p.onLabels} />}>
        {d.summary.labels.length === 0 ? (
          <span className="muted">No labels</span>
        ) : (
          <span className="chip-row">
            {d.summary.labels.map((l) => (
              <LabelChip key={l.name} label={l} />
            ))}
          </span>
        )}
      </RailSection>
      <RailSection title="Milestone">
        {d.milestone ?? <span className="muted">No milestone</span>}
        <span className="muted"> · </span>
        <EditLink disabled={p.disabled} onClick={p.onMilestone}>
          {d.milestone ? 'Change' : 'Set'}
        </EditLink>
      </RailSection>
      <RailSection title="Linked PR">
        {d.linkedPrs.length === 0 ? (
          <span className="muted">No linked PR</span>
        ) : (
          d.linkedPrs.map((pr) => (
            <button type="button" className="link-btn rail-pr" key={`${pr.repo}#${pr.number}`} onClick={() => p.onOpenPr(pr.repo, pr.number)}>
              {repoLabel(pr.repo)} #{pr.number}
              {pr.isDraft ? ' · draft' : ''}
            </button>
          ))
        )}
      </RailSection>
      <RailSection title="Orca">
        {sessions.length === 0 ? (
          <span className="muted">No session</span>
        ) : (
          sessions.map((x) => (
            <div key={x.id}>
              <span className="rail-orca" aria-hidden="true">
                ⟳
              </span>{' '}
              {x.name} · {x.state}
            </div>
          ))
        )}
      </RailSection>
    </>
  );
}

function DispatchMode(p: ActionsProps) {
  const b = bot();
  const mode = p.dispatchMode ?? 'worker';
  const canDispatch = !!p.dispatch;
  const canBot = b.enabled && !!p.bot;
  const handTo = mode === 'bot' && canBot ? p.bot : undefined;
  const setup = mode === 'worker' && !b.enabled ? p.onSetupBot : undefined;
  const onMode = p.onMode ?? ((m: 'worker' | 'bot') => {});
  const onPick = p.onPick ?? (() => {});
  const any = canDispatch || canBot || setup || p.copyAvailable;
  return (
    <div className="dispatch-mode">
      {any ? (
        <>
          <DispatchModeSwitch
            mode={mode}
            botsOff={!canBot}
            disabled={p.disabled}
            onMode={onMode}
          />
          {handTo ? (
            <BotSelect
              options={p.botOptions ?? []}
              value={p.botKey}
              disabled={p.busy}
              onPick={onPick}
            />
          ) : null}
          {setup ? (
            <>
              <Btn keyHint="L" onClick={setup}>
                Set up bot
              </Btn>
              <span className="muted small">Bot is off. Opens Settings, Bot pane.</span>
            </>
          ) : null}
          {p.copyAvailable ? (
            <Btn
              keyHint="C"
              className="muted small"
              disabled={p.disabled}
              onClick={p.copyPrompt}
            >
              Copy for agent
            </Btn>
          ) : null}
        </>
      ) : null}
      {p.liveSession ? (
        <p className="muted small">
          {`A live Orca session already works on #${p.liveSession}.`}
        </p>
      ) : null}
    </div>
  );
}

/** Pinned panel at the bottom of the sidebar. */
export function ActionsPanel(p: ActionsProps) {
  return (
    <div className="actions-panel">
      <div className="actions-label">ACTIONS</div>
      <div className="actions-grid">
        <Btn primary keyHint="c" disabled={p.disabled} onClick={p.onComment}>
          Comment
        </Btn>
        <Btn keyHint="e" disabled={p.disabled} onClick={p.onEditTitle}>
          Edit title
        </Btn>
        {p.closed ? null : (
          <>
            <Btn primary={p.emphasis?.close} keyHint="x" disabled={p.disabled} onClick={() => p.onClose('COMPLETED')}>
              Close as completed
            </Btn>
            <Btn primary={p.emphasis?.notPlanned} keyHint="X" disabled={p.disabled} onClick={() => p.onClose('NOT_PLANNED')}>
              Not planned
            </Btn>
          </>
        )}
        <Btn className={p.closed ? 'actions-reopen' : undefined} keyHint="o" disabled={p.disabled || !p.closed} onClick={p.onReopen}>
          Reopen
        </Btn>
        {p.closed ? null : <span className="muted small actions-note">disabled while open</span>}
        <Btn className="actions-new" keyHint="n" disabled={p.disabled} onClick={p.onNew}>
          + New issue
        </Btn>
        <DispatchMode {...p} />
      </div>
    </div>
  );
}
