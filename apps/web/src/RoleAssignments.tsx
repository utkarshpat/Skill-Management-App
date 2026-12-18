import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { FormDialog } from './FormDialog';
import { authenticatedFetch } from './auth';
import { readApiResponse } from './api-response';
interface Person {
  id: string;
  displayName: string;
  employeeCode: string;
  active: boolean;
  roleIds: string[];
}
interface Role {
  id: string;
  name: string;
}
type Draft = Record<string, string[]>;
export function RoleAssignments({
  people,
  roles,
  departments,
  membership,
  department,
  onDepartmentChange,
  draft,
  setDraft,
  busy,
  canManage,
  onSave,
  actionsContainer,
  message,
  server,
}: {
  people: Person[];
  roles: Role[];
  departments: { id: string; name: string }[];
  membership: Record<string, string | undefined>;
  department: string;
  onDepartmentChange: (id: string) => void;
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
  busy: boolean;
  canManage: boolean;
  onSave: () => void;
  actionsContainer: HTMLElement | null;
  message?: ReactNode;
  server?: { url: string; revision: number; reload: () => Promise<unknown> };
}) {
  const [search, setSearch] = useState(''),
    [open, setOpen] = useState(false),
    [readPage, setReadPage] = useState(0),
    [readRolePage, setReadRolePage] = useState(0),
    [personPage, setPersonPage] = useState(0),
    [rolePage, setRolePage] = useState(0);
  const [serverResult, setServerResult] = useState<{
    key: string;
    people: Person[];
    roles: Role[];
    total: number;
    departments: { id: string; name: string }[];
  }>();
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
    revisionChanged: boolean;
  }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!canManage) setOpen(false);
  }, [canManage]);
  const query = new URLSearchParams({
    page: String((open ? personPage : readPage) + 1),
    size: open ? '3' : '25',
    search,
  });
  if (department) query.set('department', department);
  const url = server ? server.url + '?' + query : '';
  const key = `${url}:${server?.revision}:${retry}`;
  const serverRevision = server?.revision;
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await readApiResponse<
          Omit<NonNullable<typeof serverResult>, 'key'> & { revision: number }
        >(
          await authenticatedFetch(url, { signal: abort.signal }),
          'Role assignments could not load.',
        );
        if (abort.signal.aborted) return;
        if (result.revision !== serverRevision)
          throw Object.assign(Error('Access changed. Reload current configuration.'), {
            status: 409,
          });
        if (open)
          setPersonPage(page => Math.min(page, Math.max(0, Math.ceil(result.total / 3) - 1)));
        else setReadPage(page => Math.min(page, Math.max(0, Math.ceil(result.total / 25) - 1)));
        setServerResult({ key, ...result });
      } catch (error) {
        if (!abort.signal.aborted)
          setFailure({
            key,
            message: error instanceof Error ? error.message : 'Role assignments could not load.',
            revisionChanged: (error as { status?: number })?.status === 409,
          });
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [key, url, open, serverRevision]);
  const loaded = serverResult?.key === key ? serverResult : undefined;
  const failed = failure?.key === key ? failure : undefined;
  const waiting = Boolean(server && !loaded);
  const displayedRoles = server ? (serverResult?.roles ?? []) : roles;
  const displayedDepartments = server ? (serverResult?.departments ?? []) : departments;
  const visible = useMemo(
    () =>
      people.filter(
        person =>
          (person.displayName + ' ' + person.employeeCode)
            .toLowerCase()
            .includes(search.toLowerCase()) &&
          (!department || membership[person.id] === department),
      ),
    [people, search, department, membership],
  );
  const total = server ? (loaded?.total ?? 0) : visible.length;
  const readPersonPage = server
    ? readPage
    : Math.min(readPage, Math.max(0, Math.ceil(total / 25) - 1));
  const readRolesPage = Math.min(
    readRolePage,
    Math.max(0, Math.ceil(displayedRoles.length / 10) - 1),
  );
  const effectivePage = server
    ? personPage
    : Math.min(personPage, Math.max(0, Math.ceil(total / 3) - 1));
  const pageStatus = failed ? (
    <p role="alert">
      {failed.message}{' '}
      <button
        className="secondary-button"
        onClick={async () => {
          if (failed.revisionChanged) {
            try {
              await server?.reload();
            } catch {
              return;
            }
          }
          setRetry(value => value + 1);
        }}
      >
        {failed.revisionChanged ? 'Reload current configuration' : 'Retry'}
      </button>
    </p>
  ) : (
    <p role="status">Loading role assignments…</p>
  );
  const filters = (
    <div className="catalogue-filters">
      <label className="list-search">
        <input
          aria-label="Search role assignments"
          placeholder="Search people…"
          maxLength={150}
          disabled={busy}
          value={search}
          onChange={event => {
            setSearch(event.target.value.slice(0, 150));
            setPersonPage(0);
            setReadPage(0);
          }}
        />
      </label>
      <label className="department-filter">
        Accounts/Clients
        <select
          disabled={busy}
          value={department}
          onChange={event => {
            onDepartmentChange(event.target.value);
            setPersonPage(0);
            setReadPage(0);
          }}
        >
          <option value="">All people</option>
          {displayedDepartments.map(item => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
  function matrix(editable: boolean) {
    if (server && editable !== open) return null;
    if (waiting) return pageStatus;
    const shownPeople = editable
        ? (loaded?.people ?? visible.slice(effectivePage * 3, effectivePage * 3 + 3))
        : (loaded?.people ?? visible.slice(readPersonPage * 25, readPersonPage * 25 + 25)),
      shownRoles = editable
        ? displayedRoles.slice(rolePage * 3, rolePage * 3 + 3)
        : displayedRoles.slice(readRolesPage * 10, readRolesPage * 10 + 10);
    return (
      <table className={editable ? 'dialog-table assignment-table' : ''}>
        <thead>
          <tr>
            <th scope="col">Person</th>
            {shownRoles.map(role => (
              <th scope="col" key={role.id}>
                {role.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shownPeople.map(person => (
            <tr key={person.id}>
              <th scope="row">
                <strong>{person.displayName}</strong>
                <small>
                  {person.employeeCode}
                  {!person.active ? ' · Suspended' : ''}
                </small>
              </th>
              {shownRoles.map(role => (
                <td key={role.id}>
                  <input
                    type="checkbox"
                    disabled={!editable || busy}
                    aria-label={
                      (editable ? 'Assign ' : 'Current ') + role.name + ' to ' + person.displayName
                    }
                    checked={(editable
                      ? (draft[person.id] ?? person.roleIds)
                      : person.roleIds
                    ).includes(role.id)}
                    onChange={event =>
                      setDraft(current => {
                        const ids = current[person.id] ?? person.roleIds,
                          next = event.target.checked
                            ? [...ids, role.id]
                            : ids.filter(id => id !== role.id),
                          result = { ...current };
                        if (
                          JSON.stringify([...next].sort()) ===
                          JSON.stringify([...person.roleIds].sort())
                        )
                          delete result[person.id];
                        else result[person.id] = next;
                        return result;
                      })
                    }
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <>
      {actionsContainer &&
        canManage &&
        createPortal(
          <button
            className="admin-primary"
            disabled={busy}
            onClick={() => {
              setPersonPage(0);
              setRolePage(0);
              setOpen(true);
            }}
          >
            Edit assignments
          </button>,
          actionsContainer,
        )}
      <section className="profile-panel">
        {filters}
        {displayedRoles.length > 10 && (
          <div className="compact-pagination">
            <span>
              Roles {readRolesPage * 10 + 1}–
              {Math.min(readRolesPage * 10 + 10, displayedRoles.length)} of {displayedRoles.length}
            </span>
            <button
              className="secondary-button"
              disabled={busy || readRolesPage === 0}
              onClick={() => setReadRolePage(readRolesPage - 1)}
            >
              Previous templates
            </button>
            <button
              className="secondary-button"
              disabled={busy || (readRolesPage + 1) * 10 >= displayedRoles.length}
              onClick={() => setReadRolePage(readRolesPage + 1)}
            >
              Next templates
            </button>
          </div>
        )}
        <div className="audit-scroll assignment-matrix">{matrix(false)}</div>
        {!open && total > 25 && (
          <div className="compact-pagination">
            <span>
              {readPersonPage * 25 + 1}–{Math.min(readPersonPage * 25 + 25, total)} of {total}{' '}
              people
            </span>
            <button
              className="secondary-button"
              disabled={busy || readPersonPage === 0}
              onClick={() => setReadPage(readPersonPage - 1)}
            >
              Previous roster page
            </button>
            <button
              className="secondary-button"
              disabled={busy || (readPersonPage + 1) * 25 >= total}
              onClick={() => setReadPage(readPersonPage + 1)}
            >
              Next roster page
            </button>
          </div>
        )}
        {!waiting && !open && !total && <p>No matching people.</p>}
      </section>
      {open && canManage && (
        <FormDialog
          title="Role assignments"
          message={message}
          busy={busy}
          onClose={() => setOpen(false)}
          footer={
            <>
              <span>{Object.keys(draft).length} people changed</span>
              {Object.keys(draft).length > 0 && (
                <button className="secondary-button" disabled={busy} onClick={() => setDraft({})}>
                  Discard selections
                </button>
              )}
              <button className="secondary-button" disabled={busy} onClick={() => setOpen(false)}>
                Close
              </button>
              <button
                className="microsoft-button"
                disabled={busy || waiting || !Object.keys(draft).length}
                onClick={onSave}
              >
                {busy ? 'Saving…' : 'Save assignments'}
              </button>
            </>
          }
        >
          {filters}
          <div className="compact-pagination">
            <span>
              Roles {rolePage * 3 + 1}–{Math.min(rolePage * 3 + 3, displayedRoles.length)} of{' '}
              {displayedRoles.length}
            </span>
            <button
              className="secondary-button"
              disabled={busy || rolePage === 0}
              onClick={() => setRolePage(value => value - 1)}
            >
              Previous roles
            </button>
            <button
              className="secondary-button"
              disabled={busy || (rolePage + 1) * 3 >= displayedRoles.length}
              onClick={() => setRolePage(value => value + 1)}
            >
              Next roles
            </button>
          </div>
          {matrix(true)}
          <div className="compact-pagination">
            <span>
              {total ? effectivePage * 3 + 1 : 0}–{Math.min(effectivePage * 3 + 3, total)} of{' '}
              {total} people
            </span>
            <button
              className="secondary-button"
              disabled={busy || effectivePage === 0}
              onClick={() => setPersonPage(effectivePage - 1)}
            >
              Previous people
            </button>
            <button
              className="secondary-button"
              disabled={busy || (effectivePage + 1) * 3 >= total}
              onClick={() => setPersonPage(effectivePage + 1)}
            >
              Next people
            </button>
          </div>
        </FormDialog>
      )}
    </>
  );
}
