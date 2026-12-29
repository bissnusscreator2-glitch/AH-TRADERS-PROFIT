import fs from 'node:fs';
import path from 'node:path';
import {
  buildProjectFileTree,
  createProjectFolder,
  deleteProjectEntry,
  listAggregatedProblems,
  readProjectFile,
  redactSecretsForAi,
  renameOrMoveProjectEntry,
  resolveSafeProjectPath,
  saveProjectFile,
  scanContentForSecrets,
  searchProjectFiles,
} from './ideService.ts';
import { addAuditLog } from './store.ts';
import type { IdeTreeNode } from '../src/components/admin/AdminIdeTypes.ts';

export type IdeToolName = 'list_dir' | 'read_file' | 'search_code' | 'get_problems' | 'get_dependencies';

export interface IdeToolCall {
  tool: IdeToolName;
  path?: string;
  query?: string;
  mode?: 'content' | 'name';
  startLine?: number;
  endLine?: number;
}

export interface IdeToolTrace {
  tool: IdeToolName;
  target: string;
  ok: boolean;
  summary: string;
}

export type IdeProposedActionType = 'create_file' | 'edit_file' | 'create_folder' | 'rename_move' | 'delete_file';

export interface IdeProposedAction {
  id: string;
  type: IdeProposedActionType;
  path: string;
  toPath?: string;
  content?: string;
  description?: string;
  exists?: boolean;
  requiresConfirm?: boolean;
  secretWarnings?: Array<{ label: string; count: number }>;
  error?: string;
}

export interface IdeActionApplyResult {
  id: string;
  type: IdeProposedActionType;
  path: string;
  toPath?: string;
  ok: boolean;
  backupId?: string | null;
  error?: string;
}

const VALID_TOOLS = new Set<IdeToolName>(['list_dir', 'read_file', 'search_code', 'get_problems', 'get_dependencies']);
const VALID_ACTION_TYPES = new Set<IdeProposedActionType>([
  'create_file',
  'edit_file',
  'create_folder',
  'rename_move',
  'delete_file',
]);

/**
 * Generates a compact, secret-safe project file tree map of the AH TRADING repository.
 */
export function buildCompactProjectTreeSummary(maxLines = 240): string {
  try {
    const rootNodes = buildProjectFileTree('', 4);
    const lines: string[] = [];
    let truncated = false;

    const walk = (nodes: IdeTreeNode[], depth: number) => {
      for (const n of nodes) {
        if (lines.length >= maxLines) {
          truncated = true;
          return;
        }
        const indent = '  '.repeat(depth);
        lines.push(`${indent}${n.type === 'directory' ? `${n.name}/` : n.name}`);
        if (n.type === 'directory' && n.children && n.children.length > 0 && depth < 3) {
          walk(n.children, depth + 1);
        }
      }
    };
    walk(rootNodes, 0);
    if (truncated) {
      lines.push('... (truncated — use list_dir or search_code to inspect deeper folders)');
    }
    return lines.join('\n');
  } catch (err) {
    return `(Unable to read project tree: ${err instanceof Error ? err.message : String(err)})`;
  }
}

/**
 * Executes a single safe, read-only project inspection tool requested by the Coding AI.
 */
export function executeIdeProjectTool(call: IdeToolCall): { trace: IdeToolTrace; output: string } {
  try {
    if (call.tool === 'list_dir') {
      const target = String(call.path || '').trim();
      const nodes = buildProjectFileTree(target, 2);
      const formatted = nodes.map((n) => {
        const prefix = n.type === 'directory' ? '[DIR] ' : '[FILE]';
        const extra = n.type === 'file' && typeof n.size === 'number' ? ` (${n.size}B)` : '';
        return `${prefix} ${n.path}${extra}`;
      });
      return {
        trace: {
          tool: 'list_dir',
          target: target || '/',
          ok: true,
          summary: `${nodes.length} entries`,
        },
        output: formatted.length > 0 ? formatted.slice(0, 150).join('\n') : '(empty directory)',
      };
    }

    if (call.tool === 'read_file') {
      const target = String(call.path || '').trim();
      if (!target) {
        throw new Error('read_file requires a "path" parameter.');
      }
      const file = readProjectFile(target);
      const allLines = file.content.split(/\r?\n/);
      const start = Math.max(1, Number(call.startLine) || 1);
      const end = Math.min(allLines.length, Number(call.endLine) || Math.min(allLines.length, start + 399));
      const slice = allLines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join('\n');
      const redacted = redactSecretsForAi(slice).slice(0, 24_000);
      const moreHint = end < allLines.length ? `\n... (${allLines.length - end} more lines; call read_file with startLine=${end + 1})` : '';
      return {
        trace: {
          tool: 'read_file',
          target: file.path,
          ok: true,
          summary: `lines ${start}-${end} of ${allLines.length}`,
        },
        output: `FILE: ${file.path} (lines ${start}-${end}/${allLines.length}, secrets redacted)\n${redacted}${moreHint}`,
      };
    }

    if (call.tool === 'search_code') {
      const query = String(call.query || '').trim();
      if (!query) {
        throw new Error('search_code requires a "query" parameter.');
      }
      const mode: 'content' | 'name' = call.mode === 'name' ? 'name' : 'content';
      const hits = searchProjectFiles(query, mode, 60);
      const lines = hits.map((h) =>
        mode === 'name'
          ? h.path
          : `${h.path}${h.line ? `:${h.line}` : ''} -> ${redactSecretsForAi(h.preview || '')}`
      );
      return {
        trace: {
          tool: 'search_code',
          target: query,
          ok: true,
          summary: `${hits.length} match(es)`,
        },
        output: lines.length > 0 ? lines.join('\n') : `No matches found for "${query}" (${mode}).`,
      };
    }

    if (call.tool === 'get_problems') {
      const problems = listAggregatedProblems({ status: 'OPEN' }).slice(0, 40);
      const lines = problems.map((p) => {
        const loc = p.file ? ` (${p.file}${p.line ? `:${p.line}` : ''})` : '';
        return `[${p.severity}] ${p.source}/${p.code}${loc}: ${redactSecretsForAi(p.message)}`;
      });
      return {
        trace: {
          tool: 'get_problems',
          target: 'OPEN',
          ok: true,
          summary: `${problems.length} open problem(s)`,
        },
        output: lines.length > 0 ? lines.join('\n') : 'No open problems recorded.',
      };
    }

    if (call.tool === 'get_dependencies') {
      const target = String(call.path || '').trim();
      if (!target) {
        throw new Error('get_dependencies requires a "path" parameter.');
      }
      const file = readProjectFile(target);
      const imports: string[] = [];
      const importRe = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|require\(['"]([^'"]+)['"]\)/g;
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(file.content)) !== null) {
        const spec = m[1] || m[2];
        if (spec && !imports.includes(spec)) imports.push(spec);
      }

      const baseName = path.posix.basename(file.path).replace(/\.(tsx|ts|jsx|js|mjs|cjs)$/, '');
      const reverseHits = searchProjectFiles(baseName, 'content', 40)
        .filter((h) => h.path !== file.path && /import|from|require/.test(h.preview || ''))
        .map((h) => `${h.path}:${h.line ?? 1}`);

      return {
        trace: {
          tool: 'get_dependencies',
          target: file.path,
          ok: true,
          summary: `${imports.length} imports, ${reverseHits.length} reverse refs`,
        },
        output: [
          `FILE: ${file.path}`,
          `Imports (${imports.length}):\n${imports.length > 0 ? imports.map((i) => `  - ${i}`).join('\n') : '  (none)'}`,
          `Likely Imported By (${reverseHits.length}):\n${reverseHits.length > 0 ? reverseHits.slice(0, 25).map((r) => `  - ${r}`).join('\n') : '  (none found)'}`,
        ].join('\n'),
      };
    }

    throw new Error(`Unsupported tool "${String(call.tool)}".`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      trace: {
        tool: call.tool,
        target: call.path || call.query || '',
        ok: false,
        summary: msg.slice(0, 120),
      },
      output: `TOOL_ERROR (${call.tool}): ${msg}`,
    };
  }
}

/**
 * Parses ```ah-tool ... ``` blocks from model output.
 */
export function parseIdeToolCalls(text: string): { calls: IdeToolCall[]; cleanedText: string; parseErrors: string[] } {
  const calls: IdeToolCall[] = [];
  const parseErrors: string[] = [];
  const regex = /```ah-tool\s*\r?\n([\s\S]*?)```/gi;
  let cleanedText = text;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const raw = match[1].trim();
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') {
          parseErrors.push('Tool call entry must be a JSON object.');
          continue;
        }
        const obj = item as Record<string, unknown>;
        const tool = String(obj.tool || '').trim() as IdeToolName;
        if (!VALID_TOOLS.has(tool)) {
          parseErrors.push(`Unknown tool "${tool || '(empty)'}". Valid tools: ${Array.from(VALID_TOOLS).join(', ')}.`);
          continue;
        }
        calls.push({
          tool,
          path: typeof obj.path === 'string' ? obj.path : undefined,
          query: typeof obj.query === 'string' ? obj.query : undefined,
          mode: obj.mode === 'name' ? 'name' : 'content',
          startLine: typeof obj.startLine === 'number' ? obj.startLine : undefined,
          endLine: typeof obj.endLine === 'number' ? obj.endLine : undefined,
        });
      }
      cleanedText = cleanedText.replace(match[0], '');
    } catch (err) {
      parseErrors.push(`Malformed JSON in ah-tool block: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { calls: calls.slice(0, 8), cleanedText: cleanedText.trim(), parseErrors };
}

/**
 * Parses ```ah-actions ... ``` JSON blocks describing multi-file/folder operations
 * proposed by Coding AI. Validates every path safely against project-root confinement.
 */
export function parseIdeProposedActions(text: string): { actions: IdeProposedAction[]; cleanedText: string; parseErrors: string[] } {
  const actions: IdeProposedAction[] = [];
  const parseErrors: string[] = [];
  const regex = /```ah-actions\s*\r?\n([\s\S]*?)```/gi;
  let cleanedText = text;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    const raw = match[1].trim();
    try {
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list.slice(0, 25)) {
        if (!item || typeof item !== 'object') {
          parseErrors.push('Action entry must be a JSON object.');
          continue;
        }
        const obj = item as Record<string, unknown>;
        const type = String(obj.type || '').trim() as IdeProposedActionType;
        if (!VALID_ACTION_TYPES.has(type)) {
          parseErrors.push(`Unknown action type "${type || '(empty)'}". Valid types: ${Array.from(VALID_ACTION_TYPES).join(', ')}.`);
          continue;
        }

        idx += 1;
        const rawPath = String(obj.path || obj.from || '').trim();
        const rawToPath = typeof obj.to === 'string' ? obj.to.trim() : typeof obj.toPath === 'string' ? obj.toPath.trim() : undefined;
        const content = typeof obj.content === 'string' ? obj.content : undefined;
        const description = typeof obj.description === 'string' ? obj.description.slice(0, 200) : undefined;

        let exists = false;
        let validationError: string | undefined;
        try {
          const safe = resolveSafeProjectPath(rawPath, false);
          exists = fs.existsSync(safe.absPath);
          if (type === 'rename_move' && rawToPath) {
            resolveSafeProjectPath(rawToPath, false);
          }
        } catch (err) {
          validationError = err instanceof Error ? err.message : String(err);
        }

        const secretWarnings = content ? scanContentForSecrets(content) : [];

        actions.push({
          id: `act-${Date.now().toString(36)}-${idx}`,
          type,
          path: rawPath,
          ...(rawToPath ? { toPath: rawToPath } : {}),
          ...(content !== undefined ? { content } : {}),
          ...(description ? { description } : {}),
          exists,
          requiresConfirm: type === 'delete_file' || (type === 'edit_file' && exists) || (type === 'create_file' && exists),
          ...(secretWarnings.length > 0 ? { secretWarnings } : {}),
          ...(validationError ? { error: validationError } : {}),
        });
      }
      cleanedText = cleanedText.replace(match[0], '');
    } catch (err) {
      parseErrors.push(`Malformed JSON in ah-actions block: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { actions, cleanedText: cleanedText.trim(), parseErrors };
}

/**
 * Applies admin-approved Coding AI filesystem actions using safe ideService primitives
 * (automatic backups, secret scanning, path-traversal protection, and audit logging).
 */
export function applyIdeProposedActions(
  actions: IdeProposedAction[],
  actor: string,
  confirmedDeletePaths: string[] = []
): IdeActionApplyResult[] {
  const confirmedDeletes = new Set(confirmedDeletePaths.map((p) => p.replace(/\\/g, '/').trim()));
  const results: IdeActionApplyResult[] = [];

  for (const act of actions.slice(0, 25)) {
    try {
      if (act.type === 'create_folder') {
        const res = createProjectFolder(act.path, actor);
        results.push({ id: act.id, type: act.type, path: res.path, ok: true });
      } else if (act.type === 'create_file') {
        if (typeof act.content !== 'string') {
          throw new Error('create_file action requires string "content".');
        }
        const safe = resolveSafeProjectPath(act.path, false);
        const alreadyExists = fs.existsSync(safe.absPath);
        const res = saveProjectFile({
          path: act.path,
          content: act.content,
          createOnly: !alreadyExists,
          reason: `AI Coding Assistant: create ${act.path}`,
          actor,
        });
        results.push({ id: act.id, type: act.type, path: res.path, ok: true, backupId: res.backupId });
      } else if (act.type === 'edit_file') {
        if (typeof act.content !== 'string') {
          throw new Error('edit_file action requires string "content".');
        }
        const res = saveProjectFile({
          path: act.path,
          content: act.content,
          reason: `AI Coding Assistant: edit ${act.path}`,
          actor,
        });
        results.push({ id: act.id, type: act.type, path: res.path, ok: true, backupId: res.backupId });
      } else if (act.type === 'rename_move') {
        if (!act.toPath) {
          throw new Error('rename_move action requires "toPath".');
        }
        const res = renameOrMoveProjectEntry(act.path, act.toPath, actor);
        results.push({ id: act.id, type: act.type, path: res.from, toPath: res.to, ok: true });
      } else if (act.type === 'delete_file') {
        const normalized = act.path.replace(/\\/g, '/').trim();
        if (!confirmedDeletes.has(normalized)) {
          throw new Error(`Deletion of "${act.path}" requires explicit confirmation.`);
        }
        const res = deleteProjectEntry(act.path, actor, true);
        results.push({ id: act.id, type: act.type, path: res.path, ok: true, backupId: res.backupId });
      } else {
        throw new Error(`Unsupported action type "${String(act.type)}".`);
      }
    } catch (err) {
      results.push({
        id: act.id,
        type: act.type,
        path: act.path,
        ...(act.toPath ? { toPath: act.toPath } : {}),
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  addAuditLog(actor, 'IDE_AI_ACTIONS_APPLY', `${okCount}/${results.length} applied`, results.map((r) => `${r.type}:${r.path}${r.ok ? '' : '(ERR)'}`).join(', ').slice(0, 260));
  return results;
}
