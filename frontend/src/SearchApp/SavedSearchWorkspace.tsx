import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
  type NavigateOptions,
} from "react-router-dom";
import { api } from "../shared/api";

export type SearchWorkspacePath = "/table" | "/tree";

type SavedSearch = {
  id: string;
  path: SearchWorkspacePath;
  search: string;
  expires_at: string;
};

type SavedSearchError = { id: string; message: string } | null;

type SearchParamsInit = URLSearchParams | string | Record<string, string> | Array<[string, string]>;
type SearchParamsSetter = (
  next: SearchParamsInit | ((previous: URLSearchParams) => SearchParamsInit),
  options?: NavigateOptions,
) => void;

type WorkspaceContextValue = {
  params: URLSearchParams;
  setParams: SearchParamsSetter;
  isSaved: boolean;
  navigate: (path: SearchWorkspacePath, params?: URLSearchParams, options?: NavigateOptions) => void;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export const SAVED_SEARCH_FALLBACK_WARNING =
  "Search results are available, but a durable short link could not be saved. Copy the current URL instead.";

export function savedSearchFallback(
  path: SearchWorkspacePath,
  params: URLSearchParams,
  state: unknown = {},
) {
  const previousState = state && typeof state === "object" ? state : {};
  return {
    to: { pathname: path, search: serializeSavedSearchParams(params) },
    state: { ...previousState, savedSearchWarning: SAVED_SEARCH_FALLBACK_WARNING },
  };
}

export function useSavedSearchWorkspace(): WorkspaceContextValue | null {
  return useContext(WorkspaceContext);
}

function workspacePath(value: unknown): SearchWorkspacePath {
  if (value === "/table" || value === "/tree") return value;
  throw new Error("Saved search has an invalid destination");
}

export function parseSavedSearch(value: unknown): SavedSearch {
  const record = value as Partial<SavedSearch> | null;
  if (!record || typeof record.id !== "string" || record.id === "") {
    throw new Error("Saved search response is missing its ID");
  }
  if (typeof record.search !== "string" || (record.search !== "" && !record.search.startsWith("?"))) {
    throw new Error("Saved search has invalid parameters");
  }
  if (typeof record.expires_at !== "string") {
    throw new Error("Saved search response is missing its expiry");
  }
  return {
    id: record.id,
    path: workspacePath(record.path),
    search: record.search,
    expires_at: record.expires_at,
  };
}

function withoutSavedID(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete("s");
  return next;
}

export function serializeSavedSearchParams(params: URLSearchParams): string {
  const value = withoutSavedID(params).toString();
  return value === "" ? "" : `?${value}`;
}

export function savedSearchLoadError(reason: unknown): string {
  const error = reason as { response?: { status?: number; data?: { error?: unknown } } };
  if (error.response?.status === 404) return "This saved search does not exist or has expired.";
  const detail = error.response?.data?.error;
  return typeof detail === "string" && detail !== "" ? detail : "Could not open this saved search.";
}

export function currentSavedSearch(savedID: string, resolved: SavedSearch | null): SavedSearch | null {
  return savedID !== "" && resolved?.id === savedID ? resolved : null;
}

export function shouldSaveLegacySearch(
  savedID: string,
  params: URLSearchParams,
  warning: string,
): boolean {
  return savedID === "" && warning === "" && (params.get("query")?.trim() ?? "") !== "";
}

export async function createSavedSearch(
  path: SearchWorkspacePath,
  params: URLSearchParams,
): Promise<SavedSearch> {
  const search = serializeSavedSearchParams(params);
  const response = await api.post("/saved-searches", { path, search });
  return parseSavedSearch({ ...response.data, path: response.data?.path ?? path, search: response.data?.search ?? search });
}

export function SavedSearchWorkspace({
  path,
  children,
}: {
  path: SearchWorkspacePath;
  children: ReactNode;
}) {
  const [routerParams, setRouterParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const savedID = routerParams.get("s") ?? "";
  const locationWarning = typeof (location.state as { savedSearchWarning?: unknown } | null)?.savedSearchWarning === "string"
    ? (location.state as { savedSearchWarning: string }).savedSearchWarning
    : "";
  const carried = (() => {
    try {
      const saved = parseSavedSearch((location.state as { savedSearch?: unknown } | null)?.savedSearch);
      return saved.id === savedID ? saved : null;
    } catch {
      return null;
    }
  })();
  const [resolved, setResolved] = useState<SavedSearch | null>(carried);
  const [params, setParamsState] = useState(() => carried ? new URLSearchParams(carried.search) : withoutSavedID(routerParams));
  const [loadError, setLoadError] = useState<SavedSearchError>(null);
  const mutation = useRef(0);
  const legacySave = useRef<{ route: string; promise: Promise<SavedSearch> } | null>(null);
  const routeIdentity = `${location.key}:${location.pathname}:${location.search}`;
  const mutationRoute = useRef(routeIdentity);
  if (mutationRoute.current !== routeIdentity) {
    mutationRoute.current = routeIdentity;
    mutation.current++;
  }
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const activeResolved = currentSavedSearch(savedID, resolved);
  const activeError = loadError?.id === savedID ? loadError.message : "";

  useEffect(() => () => {
    mutation.current++;
  }, []);

  useEffect(() => {
    if (savedID === "") {
      const next = withoutSavedID(routerParams);
      paramsRef.current = next;
      setParamsState(next);
      setResolved(null);
      setLoadError(null);

      if (!shouldSaveLegacySearch(savedID, next, locationWarning)) return;
      if (legacySave.current?.route !== routeIdentity) {
        legacySave.current = { route: routeIdentity, promise: createSavedSearch(path, next) };
      }
      const currentMutation = ++mutation.current;
      const sourceRoute = mutationRoute.current;
      void legacySave.current.promise.then((saved) => {
        if (currentMutation !== mutation.current || sourceRoute !== mutationRoute.current) return;
        setResolved(saved);
        navigate(
          { pathname: saved.path, search: `?s=${encodeURIComponent(saved.id)}` },
          { replace: true, state: { ...(location.state && typeof location.state === "object" ? location.state : {}), savedSearch: saved } },
        );
      }).catch(() => {
        if (currentMutation !== mutation.current || sourceRoute !== mutationRoute.current) return;
        navigate(
          { pathname: location.pathname, search: location.search },
          {
            replace: true,
            state: {
              ...(location.state && typeof location.state === "object" ? location.state : {}),
              savedSearchWarning: SAVED_SEARCH_FALLBACK_WARNING,
            },
          },
        );
      });
      return;
    }

    if (resolved?.id === savedID) return;
    const controller = new AbortController();
    setLoadError(null);
    api.get(`/saved-searches/${encodeURIComponent(savedID)}`, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const saved = parseSavedSearch({ ...response.data, id: response.data?.id ?? savedID });
        const next = new URLSearchParams(saved.search);
        next.delete("s");
        paramsRef.current = next;
        setParamsState(next);
        setResolved(saved);
        if (location.pathname !== saved.path) {
          navigate({ pathname: saved.path, search: `?s=${encodeURIComponent(saved.id)}` }, { replace: true, state: location.state });
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setLoadError({ id: savedID, message: savedSearchLoadError(reason) });
      });
    return () => controller.abort();
  }, [savedID, resolved?.id, location.pathname, location.search, location.state, locationWarning, navigate, path, routeIdentity, routerParams]);

  const save = useCallback((targetPath: SearchWorkspacePath, targetParams = paramsRef.current) =>
    createSavedSearch(targetPath, targetParams), []);

  const navigateWorkspace = useCallback((
    targetPath: SearchWorkspacePath,
    targetParams = paramsRef.current,
    options: NavigateOptions = {},
  ) => {
    if (savedID === "") {
      mutation.current++;
      navigate({ pathname: targetPath, search: serializeSavedSearchParams(targetParams) }, options);
      return;
    }
    const currentMutation = ++mutation.current;
    const sourceRoute = mutationRoute.current;
    setLoadError(null);
    void save(targetPath, targetParams).then((saved) => {
      if (currentMutation !== mutation.current || sourceRoute !== mutationRoute.current) return;
      setLoadError(null);
      const savedParams = withoutSavedID(new URLSearchParams(saved.search));
      paramsRef.current = savedParams;
      setParamsState(savedParams);
      setResolved(saved);
      navigate({ pathname: saved.path, search: `?s=${encodeURIComponent(saved.id)}` }, options);
    }).catch(() => {
      if (currentMutation !== mutation.current || sourceRoute !== mutationRoute.current) return;
      const fallback = savedSearchFallback(targetPath, targetParams, options.state);
      navigate(
        fallback.to,
        { ...options, state: fallback.state },
      );
    });
  }, [navigate, save, savedID]);

  const setParams: SearchParamsSetter = useCallback((next, options = {}) => {
    const value = typeof next === "function" ? next(new URLSearchParams(paramsRef.current)) : next;
    const nextParams = withoutSavedID(new URLSearchParams(value));
    paramsRef.current = nextParams;
    setParamsState(nextParams);
    if (savedID === "") {
      mutation.current++;
      setRouterParams(nextParams, options);
      return;
    }
    navigateWorkspace(activeResolved?.path ?? path, nextParams, options);
  }, [activeResolved?.path, navigateWorkspace, path, savedID, setRouterParams]);

  const value = useMemo<WorkspaceContextValue>(() => ({
    params: savedID === "" ? withoutSavedID(routerParams) : params,
    setParams,
    isSaved: savedID !== "",
    navigate: navigateWorkspace,
  }), [navigateWorkspace, params, routerParams, savedID, setParams]);

  if (savedID !== "" && !activeResolved && !activeError) return <p className="empty-state" aria-busy="true">Opening saved search…</p>;
  if (activeError && !activeResolved) return <p role="alert" className="empty-state">{activeError}</p>;
  return <WorkspaceContext.Provider value={value}>
    {locationWarning && <p role="alert" className="empty-state">{locationWarning}</p>}
    {children}
  </WorkspaceContext.Provider>;
}

export function useWorkspaceSearchParams(): [URLSearchParams, SearchParamsSetter] {
  const context = useContext(WorkspaceContext);
  const [params, setParams] = useSearchParams();
  return context ? [context.params, context.setParams] : [params, setParams];
}

export function WorkspaceLink({
  path,
  params,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Link>, "to"> & {
  path: SearchWorkspacePath;
  params: URLSearchParams;
}) {
  const context = useContext(WorkspaceContext);
  // Modified clicks cannot wait for an asynchronous save. Keep their fallback
  // destination correct; ordinary clicks below mint and use a short URL.
  const href = { pathname: path, search: serializeSavedSearchParams(params) };
  if (!context) return <Link {...props} to={href}>{children}</Link>;
  return <Link {...props} to={href} onClick={(event) => {
    props.onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    context.navigate(path, params);
  }}>{children}</Link>;
}
