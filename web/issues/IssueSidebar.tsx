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

interface EmptyLineProps {
  text: string;
  action: string;
  disabled: boolean;
  onClick: () => void;
}

function EmptyLine({ text, action, disabled, onClick }: EmptyLineProps) {
  return (
    <section className="icard icard-empty">
      <div className="icard-empty-line">
        <span>{text}</span>
        <span aria-hidden="true">·</span>
        <EditLink disabled={disabled} onClick={onClick}>
          {action}
        </EditLink>
      </div>
    </section>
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

function DispatchButton(p: ActionsProps) {
  const b = bot();
  const handTo = b.enabled ? p.bot : undefined;
  const setup = !b.enabled ? p.onSetupBot : undefined;
  if (!p.dispatch && !handTo && !setup) return null;
  const reason = p.dispatch?.reason;
  const live = p.dispatch?.live;
  const held = handTo?.held;
  return (
    <div className="actions-row actions-dispatch">
      {p.dispatch ? (
        <Btn
          keyHint="D"
          className={live === undefined ? undefined : 'dispatch-live'}
          disabled={p.disabled || p.closed || !!reason || p.dispatch.pending}
          title={reason}
          aria-describedby={live === undefined ? undefined : 'dispatch-live'}
          onClick={p.dispatch.onClick}
        >
          Dispatch with Orca
        </Btn>
      ) : null}
      {handTo ? (
        <Btn
          primary={p.emphasis?.hand}
          keyHint={held ? undefined : 'L'}
          disabled={p.disabled || p.closed || held}
          title={held ? botHeld(b) : undefined}
          aria-describedby={held ? 'bot-held' : undefined}
          onClick={handTo.onClick}
        >
          {held ? `With ${b.name}` : `Hand to ${b.name}`}
        </Btn>
      ) : null}
      {setup ? (
        <Btn keyHint="L" onClick={setup}>
          Set up bot
        </Btn>
      ) : null}
      {setup ? <span className="muted small actions-caption">Bot is off. Opens Settings, Bot pane.</span> : null}
      {held ? (
        <span id="bot-held" className="muted small actions-caption">
          {botHeld(b)}
        </span>
      ) : null}
      {live === undefined ? null : (
        <span id="dispatch-live" className="muted small actions-caption">
          {`A live Orca session already works on #${live}.`}
        </span>
      )}
    </div>
  );
}

/**
 * Layout A: the rail ends with one `Dispatch ▾` menu (Orca and the bot). Title, close and move
 * live in the `···` menu beside the title, so they are not repeated here (r2-spec 3.4).
 */
function DispatchMenu(p: ActionsProps) {
  const b = bot();
  const handTo = b.enabled ? p.bot : undefined;
  const setup = !b.enabled ? p.onSetupBot : undefined;
  const reason = p.dispatch?.reason;
  const live = p.dispatch?.live;
  const held = handTo?.held;
  const any = p.dispatch || handTo || setup;
  return (
    <div className="rail-dispatch">
      {any ? (
        <MenuButton label="Dispatch ▾" className="rail-dispatch-btn" title="Dispatch with Orca (D) or hand to the bot (L)">
          {(close) => (
            <>
              {p.dispatch ? (
                <MenuItem
                  keyHint="D"
                  disabled={p.disabled || p.closed || !!reason || p.dispatch.pending}
                  title={reason}
                  onClick={() => (close(), p.dispatch?.onClick())}
                >
                  Dispatch with Orca
                </MenuItem>
              ) : null}
              {handTo ? (
                <MenuItem
                  keyHint={held ? undefined : 'L'}
                  disabled={p.disabled || p.closed || held}
                  title={held ? botHeld(b) : undefined}
                  describedBy={held ? 'bot-held' : undefined}
                  onClick={() => (close(), handTo.onClick())}
                >
                  {held ? `With ${b.name}` : `Hand to ${b.name}`}
                </MenuItem>
              ) : null}
              {setup ? (
                <MenuItem keyHint="L" onClick={() => (close(), setup())}>
                  Set up bot
                </MenuItem>
              ) : null}
            </>
          )}
        </MenuButton>
      ) : null}
      {live === undefined ? null : <p className="muted small rail-note">{`A live Orca session already works on #${live}.`}</p>}
      {held ? (
        <p id="bot-held" className="muted small rail-note">
          {botHeld(b)}
        </p>
      ) : null}
      {setup ? <p className="muted small rail-note">Bot is off. Opens Settings, Bot pane.</p> : null}
      <p className="muted small rail-note">Edit title, close and move live in ··· beside the title.</p>
    </div>
  );
}

/** Pinned panel at the bottom of the sidebar. */
export function ActionsPanel(p: ActionsProps) {
  if (useDensityValue() === 'comfortable') return <DispatchMenu {...p} />;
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
        <DispatchButton {...p} />
      </div>
    </div>
  );
}
