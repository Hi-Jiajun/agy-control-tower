import { createHash, randomBytes } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REGISTRY_CANDIDATES = [
  '.agents/SESSION-REGISTRY.md',
  'research/SESSION-REGISTRY.md',
  'SESSION-REGISTRY.md',
];

export const MANAGED_REGISTRY_VIRTUAL_REL = '@plugin_data/SESSION-REGISTRY.md';

const ALLOWED_REGISTRY_SET = new Set(REGISTRY_CANDIDATES);

function normalizeDriveLetter(p) {
  return process.platform === 'win32' && typeof p === 'string' && /^[a-z]:/i.test(p)
    ? p[0].toUpperCase() + p.slice(1)
    : p;
}

export function getWorkspaceSettingsDir(dataDir, wsReal) {
  let canon = String(wsReal || '');
  if (canon && existsSync(canon)) {
    try {
      canon = realpathSync(canon);
    } catch {
      // keep provided path
    }
  }
  canon = normalizeDriveLetter(canon);
  return join(resolve(dataDir), 'workspaces', sha256(canon).slice(0, 16));
}

export function getManagedRegistryPath(dataDir, wsReal) {
  return join(getWorkspaceSettingsDir(dataDir, wsReal), 'SESSION-REGISTRY.md');
}

export function getRecentWorkspacesPath(dataDir) {
  return join(resolve(dataDir), 'recent-workspaces.json');
}

function safeHasRegistry(wsDir, dataDir = '') {
  try {
    return Boolean(findExistingRegistry(wsDir, { dataDir }));
  } catch {
    return false;
  }
}

export function isEphemeralSubWorktreePath(wsReal, { dataDir = '', knownRoots = null } = {}) {
  if (!wsReal || typeof wsReal !== 'string') return false;
  const norm = wsReal.replace(/\\/g, '/');
  if (/\/\.git\/worktrees(?:\/|$)/.test(norm) || /\/\.gemini\/[^/]+\/workspaces(?:\/|$)/.test(norm)) {
    return true;
  }
  if (safeHasRegistry(wsReal, dataDir)) return false;

  let hasStandaloneGit = false;
  try {
    const dotGitStat = lstatSync(join(wsReal, '.git'));
    if (dotGitStat.isFile()) return true;
    hasStandaloneGit = dotGitStat.isDirectory();
  } catch {
    hasStandaloneGit = false;
  }

  const parentDir = dirname(wsReal);
  const parentBase = basename(parentDir).toLowerCase();
  if (parentBase === 'workspaces' || parentBase === '.worktrees' || parentBase === 'worktrees') {
    const grandParent = dirname(parentDir);
    if (grandParent && grandParent !== parentDir && !hasStandaloneGit) {
      let grandHasGit = false;
      try {
        grandHasGit = existsSync(join(grandParent, '.git'));
      } catch {
        grandHasGit = false;
      }
      const grandIsKnown = knownRoots instanceof Set ? knownRoots.has(grandParent) : false;
      if (grandHasGit || grandIsKnown || safeHasRegistry(grandParent, dataDir)) {
        return true;
      }
    }
  }

  // Filter uninitialized non-git subdirectories (depth 1-3) nested inside an already-known Git or registry root
  if (!hasStandaloneGit && knownRoots instanceof Set && knownRoots.size > 0) {
    let ancestor = parentDir;
    for (let depth = 0; depth < 3; depth += 1) {
      if (!ancestor || ancestor === wsReal || ancestor === '/') break;
      if (knownRoots.has(ancestor)) {
        let ancHasGit = false;
        try {
          ancHasGit = existsSync(join(ancestor, '.git'));
        } catch {
          ancHasGit = false;
        }
        if (ancHasGit || safeHasRegistry(ancestor, dataDir)) {
          return true;
        }
      }
      const nextAnc = dirname(ancestor);
      if (!nextAnc || nextAnc === ancestor) break;
      ancestor = nextAnc;
    }
  }
  return false;
}

/**
 * Strictly read-only discovery of known workspaces across recent-workspaces.json,
 * persisted inbox metadata, and bounded sibling-directory hash matching.
 */
export function loadKnownWorkspaces(dataDir, { seedWorkspaces = [], maxEntries = 24 } = {}) {
  const result = [];
  const seen = new Set();
  const matchedHashes = new Set();
  const knownRoots = new Set();

  const recentRaw =
    dataDir && existsSync(dataDir) ? readJsonSafe(getRecentWorkspacesPath(dataDir), []) : [];
  const wsRoot = dataDir ? join(resolve(dataDir), 'workspaces') : '';
  const persistedMetaEntries = [];
  if (wsRoot && existsSync(wsRoot)) {
    try {
      for (const ent of readdirSync(wsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const wsMetaDir = join(wsRoot, ent.name);
        const inboxRaw = readJsonSafe(join(wsMetaDir, 'inbox.json'), null);
        const settingsRaw = readJsonSafe(join(wsMetaDir, 'settings.json'), null);
        const wsFromMeta =
          (inboxRaw && typeof inboxRaw.workspace === 'string' && inboxRaw.workspace.trim()) ||
          (settingsRaw && typeof settingsRaw.workspacePath === 'string' && settingsRaw.workspacePath.trim()) ||
          '';
        persistedMetaEntries.push({ hash: ent.name, wsFromMeta });
      }
    } catch {
      // ignore unreadable workspaces dir
    }
  }

  for (const raw of [
    ...(Array.isArray(seedWorkspaces) ? seedWorkspaces : []),
    ...(Array.isArray(recentRaw) ? recentRaw : []),
    ...persistedMetaEntries.map((e) => e.wsFromMeta),
  ]) {
    if (typeof raw !== 'string' || !raw) continue;
    const norm = normalizeWorkspaceInput(raw, { throwOnInvalid: false });
    if (norm) knownRoots.add(norm);
  }

  const addCandidate = (raw, { isSeed = false } = {}) => {
    if (!raw || typeof raw !== 'string') return;
    const wsReal = normalizeWorkspaceInput(raw, { throwOnInvalid: false });
    if (!wsReal || seen.has(wsReal)) return;
    seen.add(wsReal);
    matchedHashes.add(sha256(wsReal).slice(0, 16));
    if (!isSeed && isEphemeralSubWorktreePath(wsReal, { dataDir, knownRoots })) {
      return;
    }
    knownRoots.add(wsReal);
    result.push(wsReal);
  };

  for (const s of Array.isArray(seedWorkspaces) ? seedWorkspaces : []) {
    addCandidate(s, { isSeed: true });
  }

  if (!dataDir || !existsSync(dataDir)) {
    return result.slice(0, maxEntries);
  }

  if (Array.isArray(recentRaw)) {
    for (const item of recentRaw) addCandidate(item);
  }

  const unknownHashes = new Set();
  for (const entry of persistedMetaEntries) {
    if (entry.wsFromMeta) {
      addCandidate(entry.wsFromMeta);
    } else if (!matchedHashes.has(entry.hash)) {
      unknownHashes.add(entry.hash);
    }
  }

  // Bounded read-only parent/sibling hash backfill for pre-v1.7.1 workspace directories
  if (unknownHashes.size > 0 && result.length > 0) {
    const parentDirs = new Set();
    const homeReal = getHomeDir();
    for (const known of [...result]) {
      const p1 = dirname(known);
      if (p1 && p1 !== '/' && p1 !== known) {
        parentDirs.add(p1);
        const p2 = dirname(p1);
        if (p2 && p2 !== '/' && p2 !== p1 && p2 !== dirname(homeReal)) {
          parentDirs.add(p2);
        }
      }
    }
    for (const pDir of parentDirs) {
      if (unknownHashes.size === 0) break;
      try {
        const pReal = realpathSync(pDir);
        const pHash = sha256(pReal).slice(0, 16);
        if (unknownHashes.has(pHash)) {
          addCandidate(pReal);
          unknownHashes.delete(pHash);
        }
        const entries = readdirSync(pReal, { withFileTypes: true }).slice(0, 80);
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name === 'node_modules') continue;
          const childAbs = join(pReal, ent.name);
          try {
            const childReal = realpathSync(childAbs);
            const h = sha256(childReal).slice(0, 16);
            if (unknownHashes.has(h)) {
              addCandidate(childReal);
              unknownHashes.delete(h);
            }
          } catch {
            // ignore broken symlink
          }
        }
      } catch {
        // ignore unreadable parent dir
      }
    }
  }

  return result.slice(0, maxEntries);
}

export function recordKnownWorkspace(dataDir, wsReal, { maxEntries = 24 } = {}) {
  const cleanWs = normalizeWorkspaceInput(wsReal, { throwOnInvalid: false });
  if (!dataDir || !cleanWs) return [];
  const lockPath = join(resolve(dataDir), '.recent.lock');
  return withFileLockSync(lockPath, () => {
    const recentPath = getRecentWorkspacesPath(dataDir);
    const raw = readJsonSafe(recentPath, []);
    const candidates = Array.isArray(raw)
      ? raw
          .filter((item) => typeof item === 'string' && existsSync(item))
          .map((item) => normalizeWorkspaceInput(item, { throwOnInvalid: false }))
          .filter(Boolean)
      : [];
    const knownRoots = new Set([cleanWs, ...candidates]);
    const existing = candidates.filter(
      (item) => item !== cleanWs && !isEphemeralSubWorktreePath(item, { dataDir, knownRoots })
    );
    if (isEphemeralSubWorktreePath(cleanWs, { dataDir, knownRoots })) {
      const pruned = existing.slice(0, maxEntries);
      if (Array.isArray(raw) && pruned.length !== raw.length) {
        atomicWriteText(recentPath, `${JSON.stringify(pruned, null, 2)}\n`);
      }
      return pruned;
    }
    const next = [cleanWs, ...existing].slice(0, maxEntries);
    atomicWriteText(recentPath, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  });
}

export function validateCustomRegistryRelPath(relPath) {
  if (typeof relPath !== 'string') {
    throw new PathError(403, 'Custom registry path must be a string');
  }
  const trimmed = relPath.trim();
  if (!trimmed || trimmed !== relPath || trimmed.length > 180) {
    throw new PathError(403, 'Invalid custom registry relative path');
  }
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    throw new PathError(403, 'Custom registry path contains disallowed characters');
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('@') || /^[A-Za-z]:/.test(trimmed)) {
    throw new PathError(403, 'Custom registry path must be workspace-relative');
  }
  if (!trimmed.endsWith('.md')) {
    throw new PathError(403, 'Custom registry path must end with .md');
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new PathError(403, 'Path traversal blocked in custom registry path');
  }
  return trimmed;
}

export function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function getHomeDir(env = process.env) {
  return resolve(env.HOME || env.USERPROFILE || homedir());
}

function findAncestorParent(startPath, markerName) {
  if (!startPath || typeof startPath !== 'string') return '';
  let cur = resolve(startPath.trim());
  for (let i = 0; i < 16; i += 1) {
    const parent = dirname(cur);
    if (cur.endsWith(`${sep}${markerName}`)) {
      return parent;
    }
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

function safeListDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => join(dir, ent.name));
  } catch {
    return [];
  }
}

const APP_DIRS_CACHE_TTL_MS = 5000;
let appDirsCache = { key: '', expiresAt: 0, dirs: [] };

/**
 * Resolve candidate Antigravity app data directories (<appDataDir> containing brain/).
 */
export function resolveAppDataDirs({ env = process.env, hintPath = '' } = {}) {
  const cacheKey = `${env.ANTIGRAVITY_APP_DATA_DIR || ''}|${env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || ''}|${env.HOME || ''}|${env.USERPROFILE || ''}|${hintPath || ''}`;
  const now = Date.now();
  if (appDirsCache.key === cacheKey && now < appDirsCache.expiresAt && appDirsCache.dirs.length > 0) {
    return [...appDirsCache.dirs];
  }

  const seen = new Set();
  const list = [];
  const pushDir = (cand) => {
    if (!cand) return;
    const abs = resolve(cand);
    if (!seen.has(abs)) {
      seen.add(abs);
      list.push(abs);
    }
  };

  if (env.ANTIGRAVITY_APP_DATA_DIR && env.ANTIGRAVITY_APP_DATA_DIR.trim()) {
    pushDir(env.ANTIGRAVITY_APP_DATA_DIR.trim());
    appDirsCache = { key: cacheKey, expiresAt: now + APP_DIRS_CACHE_TTL_MS, dirs: list };
    return [...list];
  }

  const fromHint = findAncestorParent(hintPath, 'brain');
  if (fromHint) pushDir(fromHint);

  const execDataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execDataDir) {
    const fromSidecar = findAncestorParent(execDataDir, 'sidecar_data');
    if (fromSidecar) pushDir(fromSidecar);
  }

  const geminiRoot = join(getHomeDir(env), '.gemini');
  const preferredOrder = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
  for (const name of preferredOrder) {
    const cand = join(geminiRoot, name);
    if (existsSync(join(cand, 'brain'))) pushDir(cand);
  }
  for (const sub of safeListDirs(geminiRoot).sort()) {
    if (existsSync(join(sub, 'brain'))) pushDir(sub);
  }

  if (list.length === 0) {
    pushDir(join(geminiRoot, 'antigravity'));
  }
  appDirsCache = { key: cacheKey, expiresAt: now + APP_DIRS_CACHE_TTL_MS, dirs: list };
  return [...list];
}

/**
 * Resolve persistent plugin_data directory without creating it on read.
 */
export function resolvePluginDataDir({ env = process.env, hintPath = '' } = {}) {
  if (env.AGY_CONTROL_TOWER_DATA_DIR && env.AGY_CONTROL_TOWER_DATA_DIR.trim()) {
    return resolve(env.AGY_CONTROL_TOWER_DATA_DIR.trim());
  }
  if (env.PLUGIN_DATA && env.PLUGIN_DATA.trim()) {
    const candidate = resolve(env.PLUGIN_DATA.trim());
    if (basename(candidate) === 'control-tower') {
      return candidate;
    }
  }
  const appDirs = resolveAppDataDirs({ env, hintPath });
  return join(appDirs[0], 'plugin_data', 'control-tower');
}

export function resolveConfigDir({ env = process.env } = {}) {
  if (env.AGY_CONFIG_DIR && env.AGY_CONFIG_DIR.trim()) {
    return resolve(env.AGY_CONFIG_DIR.trim());
  }
  if (env.GEMINI_CONFIG_DIR && env.GEMINI_CONFIG_DIR.trim()) {
    return resolve(env.GEMINI_CONFIG_DIR.trim());
  }
  return join(getHomeDir(env), '.gemini', 'config');
}

const PROJECT_INDEX_CACHE_TTL_MS = 5000;
let projectIndexCache = { dir: '', expiresAt: 0, projects: [], sidecarIds: new Set() };

function loadAntigravityProjectsIndex({ env = process.env } = {}) {
  const projectsDir = join(resolveConfigDir({ env }), 'projects');
  const now = Date.now();
  if (projectIndexCache.dir === projectsDir && now < projectIndexCache.expiresAt) {
    return projectIndexCache;
  }
  const projects = [];
  const sidecarIds = new Set();
  if (existsSync(projectsDir)) {
    try {
      for (const ent of readdirSync(projectsDir, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
        const abs = join(projectsDir, ent.name);
        const raw = readJsonSafe(abs, null);
        if (!raw || typeof raw !== 'object') continue;
        const projId = typeof raw.id === 'string' ? raw.id.trim() : '';
        if (!projId) continue;
        if (raw.sidecar) {
          sidecarIds.add(projId);
          continue;
        }
        const folders = [];
        const seenFolders = new Set();
        for (const r of Array.isArray(raw.projectResources?.resources)
          ? raw.projectResources.resources
          : []) {
          const uri = String(
            r?.folderUri ||
              r?.gitFolder?.folderUri ||
              r?.localFolder?.folderUri ||
              r?.workspaceUri ||
              ''
          ).trim();
          if (!uri) continue;
          let fsPath = uri;
          if (uri.startsWith('file://')) {
            try {
              fsPath = fileURLToPath(uri);
            } catch {
              continue;
            }
          }
          const norm =
            normalizeWorkspaceInput(fsPath, { throwOnInvalid: false }) ||
            normalizeDriveLetter(resolve(fsPath));
          if (norm && !seenFolders.has(norm)) {
            seenFolders.add(norm);
            folders.push(norm);
          }
        }
        if (folders.length > 0) {
          let mtimeMs = 0;
          try {
            mtimeMs = statSync(abs).mtimeMs || 0;
          } catch {
            mtimeMs = 0;
          }
          projects.push({
            id: projId,
            name: String(raw.name || '').trim(),
            folders,
            mtimeMs,
          });
        }
      }
    } catch {
      // ignore unreadable projects directory
    }
  }
  projectIndexCache = {
    dir: projectsDir,
    expiresAt: now + PROJECT_INDEX_CACHE_TTL_MS,
    projects,
    sidecarIds,
  };
  return projectIndexCache;
}

export function isSidecarProjectInConfig(projectId, { env = process.env } = {}) {
  const clean = String(projectId || '').trim();
  if (!clean) return false;
  const idx = loadAntigravityProjectsIndex({ env });
  return idx.sidecarIds.has(clean);
}

export function resolveWorkspaceProjectIdFromConfig(wsReal, { env = process.env } = {}) {
  const targetWs = normalizeWorkspaceInput(wsReal, { throwOnInvalid: false });
  if (!targetWs) return '';
  const idx = loadAntigravityProjectsIndex({ env });
  const matches = idx.projects.filter((p) => p.folders.includes(targetWs));
  if (matches.length === 0) return '';
  const targetBaseLower = basename(targetWs).toLowerCase();
  matches.sort((a, b) => {
    const aSingle = a.folders.length === 1;
    const bSingle = b.folders.length === 1;
    if (aSingle !== bSingle) return aSingle ? -1 : 1;
    const aPrimary = a.folders[0] === targetWs;
    const bPrimary = b.folders[0] === targetWs;
    if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
    const aName = a.name.toLowerCase() === targetBaseLower;
    const bName = b.name.toLowerCase() === targetBaseLower;
    if (aName !== bName) return aName ? -1 : 1;
    if (a.folders.length !== b.folders.length) return a.folders.length - b.folders.length;
    return b.mtimeMs - a.mtimeMs;
  });
  return matches[0].id;
}

export class PathError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    if (extra && typeof extra === 'object') {
      this.extra = extra;
    }
  }
}

export function resolveCommandExecutable(cmd, { env = process.env, extraDirs = [] } = {}) {
  if (!cmd || typeof cmd !== 'string') return '';
  const pathRaw = env.PATH || env.Path || env.path || '';
  const dirs = [...pathRaw.split(delimiter).filter(Boolean), ...extraDirs.filter(Boolean)];
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const cand = join(
        dir,
        process.platform === 'win32' && !cmd.toLowerCase().endsWith(ext.toLowerCase())
          ? `${cmd}${ext}`
          : cmd
      );
      try {
        accessSync(cand, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
        if (statSync(cand).isFile()) return cand;
      } catch {
        // continue
      }
    }
  }
  return '';
}

export function resolveAgentApiSpec({ env = process.env, hintPath = '' } = {}) {
  const exe = env.ANTIGRAVITY_AGENTAPI_EXE && String(env.ANTIGRAVITY_AGENTAPI_EXE).trim();
  if (exe) {
    const isNodeScript = /\.m?js$/i.test(exe);
    return {
      file: isNodeScript ? process.execPath : exe,
      prefixArgs: isNodeScript ? [exe, 'agentapi'] : ['agentapi'],
      available: existsSync(exe),
    };
  }
  const home = env.HOME || env.USERPROFILE || homedir();
  const extraDirs = [
    ...resolveAppDataDirs({ env, hintPath }).map((d) => join(d, 'bin')),
    home ? join(resolve(home), '.local', 'bin') : '',
  ];
  const found = resolveCommandExecutable('agentapi', { env, extraDirs });
  return { file: found || 'agentapi', prefixArgs: [], available: Boolean(found) };
}

export function normalizeWorkspaceInput(raw, { throwOnInvalid = false } = {}) {
  if (!raw || typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (text.startsWith('file://')) {
    try {
      text = fileURLToPath(text);
    } catch {
      if (throwOnInvalid) throw new PathError(400, 'Invalid workspace file URI');
      return null;
    }
  }
  if (!isAbsolute(text)) {
    text = resolve(text);
  }
  if (!existsSync(text)) {
    if (throwOnInvalid) throw new PathError(400, 'Workspace directory does not exist');
    return null;
  }
  try {
    const real = realpathSync(text);
    if (!statSync(real).isDirectory()) {
      if (throwOnInvalid) throw new PathError(400, 'Workspace path is not a directory');
      return null;
    }
    return normalizeDriveLetter(real);
  } catch {
    if (throwOnInvalid) throw new PathError(400, 'Failed to resolve workspace directory');
    return null;
  }
}

export function isInsideDir(rootReal, targetReal) {
  const rel = relative(normalizeDriveLetter(rootReal), normalizeDriveLetter(targetReal));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function canonicalizeMissingRoot(absPath) {
  let cur = resolve(absPath);
  const tail = [];
  for (let i = 0; i < 32; i += 1) {
    if (existsSync(cur)) {
      try {
        return join(realpathSync(cur), ...tail.reverse());
      } catch {
        return resolve(absPath);
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.push(basename(cur));
    cur = parent;
  }
  return resolve(absPath);
}

export function assertSafeTargetWithinRoot(
  rootReal,
  candidate,
  { allowMissing = false, rootLabel = 'workspace', notFoundMessage = 'SESSION-REGISTRY.md not found' } = {}
) {
  const rootCanon = canonicalizeMissingRoot(rootReal);
  if (!isInsideDir(rootCanon, candidate)) {
    throw new PathError(403, 'Path traversal blocked');
  }

  // Walk up to nearest existing ancestor within rootCanon to prevent multi-level symlink directory escape
  let anc = dirname(candidate);
  for (let depth = 0; depth < 32; depth += 1) {
    if (!isInsideDir(rootCanon, anc)) break;
    let ancLst = null;
    try {
      ancLst = lstatSync(anc);
    } catch {
      ancLst = null;
    }
    if (ancLst) {
      let ancReal;
      try {
        ancReal = realpathSync(anc);
      } catch {
        throw new PathError(403, `Parent symlink escapes ${rootLabel}`);
      }
      if (!isInsideDir(rootCanon, ancReal)) {
        throw new PathError(403, `Parent symlink escapes ${rootLabel}`);
      }
      break;
    }
    if (anc === rootCanon) break;
    const nextAnc = dirname(anc);
    if (nextAnc === anc) break;
    anc = nextAnc;
  }

  let lst = null;
  try {
    lst = lstatSync(candidate);
  } catch {
    lst = null;
  }

  if (lst) {
    if (lst.isSymbolicLink()) {
      let targetReal;
      try {
        targetReal = realpathSync(candidate);
      } catch {
        throw new PathError(403, `Registry symlink escapes ${rootLabel}`);
      }
      if (!isInsideDir(rootCanon, targetReal)) {
        throw new PathError(403, `Registry symlink escapes ${rootLabel}`);
      }
    }
    if (!statSync(candidate).isFile()) {
      throw new PathError(400, 'Registry target is not a regular file');
    }
  } else if (!allowMissing) {
    throw new PathError(404, notFoundMessage);
  }
  return candidate;
}

export function resolveRegistryTarget(
  wsReal,
  relPath,
  { allowMissing = false, dataDir = '', allowCustomRel = false } = {}
) {
  if (relPath === MANAGED_REGISTRY_VIRTUAL_REL) {
    if (!dataDir || typeof dataDir !== 'string') {
      throw new PathError(400, 'Plugin data directory is required for managed registry');
    }
    const dataRootReal = canonicalizeMissingRoot(dataDir);
    const managedCandidate = getManagedRegistryPath(dataRootReal, wsReal);
    return assertSafeTargetWithinRoot(dataRootReal, managedCandidate, {
      allowMissing,
      rootLabel: 'plugin_data',
    });
  }

  if (typeof relPath !== 'string') {
    throw new PathError(
      403,
      'Registry path must be one of .agents/SESSION-REGISTRY.md, research/SESSION-REGISTRY.md, or SESSION-REGISTRY.md'
    );
  }
  if (!ALLOWED_REGISTRY_SET.has(relPath)) {
    if (!allowCustomRel) {
      throw new PathError(
        403,
        'Registry path must be one of .agents/SESSION-REGISTRY.md, research/SESSION-REGISTRY.md, or SESSION-REGISTRY.md'
      );
    }
    validateCustomRegistryRelPath(relPath);
  }
  const candidate = resolve(wsReal, relPath);
  return assertSafeTargetWithinRoot(wsReal, candidate, { allowMissing, rootLabel: 'workspace' });
}

function readWorkspaceSettingsSafe(dataDir, wsReal) {
  if (!dataDir || !wsReal) return null;
  const settingsPath = join(getWorkspaceSettingsDir(dataDir, wsReal), 'settings.json');
  const raw = readJsonSafe(settingsPath, null);
  return raw && typeof raw === 'object' ? raw : null;
}

export function findExistingRegistry(wsReal, { dataDir = '', workspaceSettings = null } = {}) {
  if (!wsReal) return null;
  const wsCfg = workspaceSettings || readWorkspaceSettingsSafe(dataDir, wsReal);

  if (wsCfg?.registryMode === 'plugin_data' && dataDir) {
    const managedPath = getManagedRegistryPath(dataDir, wsReal);
    if (existsSync(managedPath)) {
      const target = resolveRegistryTarget(wsReal, MANAGED_REGISTRY_VIRTUAL_REL, {
        allowMissing: false,
        dataDir,
      });
      return { relPath: MANAGED_REGISTRY_VIRTUAL_REL, absPath: target, isManaged: true };
    }
  }

  if (wsCfg?.registryMode === 'workspace_custom' && wsCfg?.customRegistryRelPath) {
    try {
      const customRel = validateCustomRegistryRelPath(wsCfg.customRegistryRelPath);
      const customAbs = resolve(wsReal, customRel);
      if (existsSync(customAbs)) {
        const target = resolveRegistryTarget(wsReal, customRel, {
          allowMissing: false,
          allowCustomRel: true,
        });
        return { relPath: customRel, absPath: target, isManaged: false };
      }
    } catch (err) {
      if (err instanceof PathError && err.message.includes('symlink')) {
        throw err;
      }
    }
  }

  for (const relPath of REGISTRY_CANDIDATES) {
    const p = resolve(wsReal, relPath);
    if (existsSync(p)) {
      const target = resolveRegistryTarget(wsReal, relPath, { allowMissing: false });
      return { relPath, absPath: target, isManaged: false };
    }
  }

  if (dataDir) {
    const managedPath = getManagedRegistryPath(dataDir, wsReal);
    if (existsSync(managedPath)) {
      const target = resolveRegistryTarget(wsReal, MANAGED_REGISTRY_VIRTUAL_REL, {
        allowMissing: false,
        dataDir,
      });
      return { relPath: MANAGED_REGISTRY_VIRTUAL_REL, absPath: target, isManaged: true };
    }
  }

  return null;
}

export function getProtectedRegistryPaths(wsReal, { dataDir = '' } = {}) {
  if (!wsReal) return [];
  const out = [];
  for (const rel of REGISTRY_CANDIDATES) {
    out.push(resolve(wsReal, rel));
  }
  if (dataDir) {
    out.push(getManagedRegistryPath(dataDir, wsReal));
    const wsCfg = readWorkspaceSettingsSafe(dataDir, wsReal);
    if (wsCfg?.customRegistryRelPath) {
      try {
        const customRel = validateCustomRegistryRelPath(wsCfg.customRegistryRelPath);
        out.push(resolve(wsReal, customRel));
      } catch {
        // ignore invalid custom rel
      }
    }
  }
  return out;
}

export function findRegistryInWorkspaces(workspacePaths, { dataDir = '' } = {}) {
  if (!Array.isArray(workspacePaths)) return null;
  for (const raw of workspacePaths) {
    const wsReal = normalizeWorkspaceInput(raw, { throwOnInvalid: false });
    if (!wsReal) continue;
    try {
      const found = findExistingRegistry(wsReal, { dataDir });
      if (found) return { workspace: wsReal, ...found };
    } catch {
      continue;
    }
  }
  return null;
}

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function withFileLockSync(lockPath, fn, { timeoutMs = 1500, staleMs = 10000 } = {}) {
  if (!lockPath) return fn();
  const parent = dirname(lockPath);
  mkdirSync(parent, { recursive: true });
  const token = `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  const deadline = Date.now() + Math.max(50, timeoutMs);
  let acquired = false;

  while (Date.now() <= deadline) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now(), token }), 'utf8');
      } finally {
        closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') break;
      const holder = readJsonSafe(lockPath, null);
      const now = Date.now();
      let emptyOrCorruptStale = false;
      if (!holder) {
        try {
          emptyOrCorruptStale = now - statSync(lockPath).mtimeMs > 250;
        } catch {
          emptyOrCorruptStale = false;
        }
      }
      const isStale =
        emptyOrCorruptStale ||
        (holder && now - Number(holder.ts || 0) > staleMs) ||
        (holder?.pid && !isPidAlive(Number(holder.pid)));
      if (isStale) {
        try {
          unlinkSync(lockPath);
          continue;
        } catch {
          // raced with another cleaner
        }
      }
      try {
        Atomics.wait(LOCK_SLEEP_BUF, 0, 0, 8);
      } catch {
        break;
      }
    }
  }

  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        const cur = readJsonSafe(lockPath, null);
        if (!cur || cur.token === token) {
          unlinkSync(lockPath);
        }
      } catch {
        // ignore cleanup race
      }
    }
  }
}

export function atomicWriteText(targetPath, content) {
  let writeTarget = targetPath;
  try {
    if (lstatSync(targetPath).isSymbolicLink()) {
      writeTarget = realpathSync(targetPath);
    }
  } catch {
    // target does not exist yet
  }
  const parent = dirname(writeTarget);
  mkdirSync(parent, { recursive: true });
  const tmp = join(parent, `.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, writeTarget);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore orphan cleanup failure
    }
    throw err;
  }
}

export function readJsonSafe(filePath, fallback = null) {
  if (!filePath || !existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}
