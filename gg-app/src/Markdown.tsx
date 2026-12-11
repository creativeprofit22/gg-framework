import {
  Children,
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  createContext,
} from "react";
import ReactMarkdown, { defaultUrlTransform, type ExtraProps } from "react-markdown";
import { toast } from "./toast";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import {
  ArrowDownIcon,
  ArrowElbowDownLeftIcon,
  ArrowUpIcon,
  CaretDownIcon,
  CaretUpDownIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  FileIcon,
  FilePlusIcon,
  GitBranchIcon,
  HashIcon,
  type Icon as PhosphorIcon,
  LightbulbIcon,
  PackageIcon,
  PlusIcon,
  PuzzlePieceIcon,
  StarIcon,
  TagIcon,
  TextAlignLeftIcon,
  WarningIcon,
} from "./phosphor-icons";
import { openProjectPath, openUrlStrict, readChatImage, sendPrompt } from "./agent";
import { PRODUCT_DISPLAY_NAME } from "./brand";
import { STEROIDS_COLLAPSIBLE_TABLE_MARKER } from "@kenkaiiii/gg-core/slash-command-contract";
import { ImageCard } from "./ImageCard";
import { openImage } from "./ImageViewer";
import { codeLanguage, codeNodeText } from "./markdown-prompt";
import { KenPromptActionContext } from "./ken-prompt-context";
import { PaneIdContext } from "./pane-context";
import {
  KEN_PROMPT_TITLE_MAX_LENGTH,
  normalizeKenPrompt,
  type KenPromptAction,
  type KenPromptActionResult,
  type KenPromptSavePreview,
} from "./ken-prompt-actions";
import {
  collapsedCode,
  diffLineKind,
  diffMetaEnd,
  isDiffLanguage,
  shouldCollapseCode,
  visibleBlockCount,
} from "./collapse";
import { marked } from "marked";
import { rehypeAnimateWords } from "./rehype-animate-words";
import { rehypeArrows } from "./rehype-arrows";
import { rehypeTables } from "./rehype-tables";
import {
  childElements,
  type ColumnKind,
  firstSortDirection,
  hastText,
  type HeaderIcon,
  headerIcon,
  relativeDate,
  type SortDirection,
  sortKey,
  sortRowOrder,
  tableToCsv,
  tableToMarkdown,
} from "./markdown-table-data";
import { useAnimatedHeight } from "./animated-height";
import "highlight.js/styles/github-dark.css";
import "./MarkdownTableExtras.css";
import { isLicenceHeader, licenceTier } from "./table-licence";

interface Props {
  children: string;
  /**
   * True while this text is actively streaming in: the trailing block wraps
   * its words in spans that fade in on mount. Off by default, and dropped
   * again once the stream settles, so finished prose carries no extra DOM.
   */
  animate?: boolean;
  /** Lets streaming content settle existing word effects on Activity return. */
  contentRef?: React.RefObject<HTMLDivElement | null>;
}

// Link destinations get local-path exceptions. Image sources keep `file://`,
// Windows drive paths and raster `data:` so MarkdownImage can read the file;
// everything else gets the default safety filter.
function markdownUrlTransform(value: string, key: string, node?: { tagName?: string }): string {
  if (key === "src" && node?.tagName === "img") {
    if (/^[a-z]:(?:[/\\]|%5c)/i.test(value)) return value.replace(/%5c/gi, "/");
    if (/^(file:\/\/|data:image\/(png|jpeg|gif|webp|bmp);)/i.test(value)) return value;
  }
  if (key === "href") {
    // Markdown percent-encodes Windows backslashes before this transform.
    if (/^[a-z]:(?:[/\\]|%5c)/i.test(value)) return value.replace(/%5c/gi, "/");
    // Known schemes retain their protocol policy, even with numeric payloads.
    const reservedScheme =
      /^(?:https?|mailto|ircs?|xmpp|javascript|data|vbscript|file|blob|about|ftps?|tel|sms|wss?):/i;
    if (!reservedScheme.test(value) && /^[^:/\\?#]+:\d+(?::\d+)?$/.test(value)) {
      return `./${value}`;
    }
    if (/^file:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        // Network file hosts are not local files.
        if (url.hostname && url.hostname !== "localhost") return "";
        return url.pathname.replace(/^\/([a-z]:\/)/i, "$1") + url.search + url.hash;
      } catch {
        return "";
      }
    }
  }
  return defaultUrlTransform(value);
}

function isExternalHref(href: string): boolean {
  const scheme = href.match(/^([a-z][a-z0-9+.-]*):/i)?.[1].toLowerCase();
  return Boolean(scheme && scheme !== "file" && scheme.length > 1);
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)([?#].*)?$/i;

/**
 * Anchor that opens outside the webview. Browser links go to the OS browser;
 * file-ish links from the agent (`src/App.tsx`, `/abs/file.ts`, `file://…`) open
 * against the originating pane's cwd.
 */
function ExternalLink({
  href,
  children,
}: {
  href?: string;
  children?: React.ReactNode;
}): React.ReactElement {
  const paneId = useContext(PaneIdContext);
  return (
    <a
      href={href}
      onClick={async (e) => {
        if (href?.startsWith("#")) return;
        e.preventDefault();
        // No usable address: a link still streaming in (its placeholder is
        // blanked by react-markdown's URL filter), an unsafe one the filter
        // removed, or `[x]()`. Following an empty href would reload the app.
        if (!href) return;
        // Captured before any await: React clears currentTarget afterwards.
        const link = e.currentTarget;
        try {
          if (isExternalHref(href)) {
            await openUrlStrict(href);
          } else if (IMAGE_FILE.test(href)) {
            // A picture the agent points at opens in the app, like one shown inline.
            const url = await readChatImage(href, paneId).catch(() => null);
            if (url) openImage(url, link);
            else await openProjectPath(href, paneId, "url");
          } else {
            await openProjectPath(href, paneId, "url");
          }
        } catch (error) {
          toast(`Could not open link: ${String(error)}`, "error");
        }
      }}
    >
      {children}
    </a>
  );
}

const CollapsibleTableContext = createContext(false);
/** Rows a folded /steroids table keeps visible (the top-ranked candidates). */
const COLLAPSED_TABLE_ROWS = 3;
/** True while the enclosing collapsible table is folded to its first rows. */
const TableFoldedContext = createContext(false);
/** Tables with at least this many body rows sort by a header click. */
const SORTABLE_TABLE_ROWS = 3;
/** How long unfolded rows keep their rise-in animation hook. */
const TABLE_REVEAL_MS = 700;

interface TableSort {
  column: number;
  kind: ColumnKind;
  direction: SortDirection;
}
/** The enclosing table's sort, or null when its headers don't sort. */
const TableSortContext = createContext<{
  sort: TableSort | null;
  toggle: (column: number, kind: ColumnKind) => void;
} | null>(null);
/** The moment the enclosing table first rendered, for relative dates; null outside one. */
const TableClockContext = createContext<number | null>(null);

const COLUMN_KINDS: readonly ColumnKind[] = ["rank", "num", "date", "id", "text"];

/** The column kind rehype-tables stored on a cell, or text. */
function cellKind(node: ExtraProps["node"]): ColumnKind {
  const value = node?.properties?.dataKind;
  return COLUMN_KINDS.find((kind) => kind === value) ?? "text";
}

/** The column index rehype-tables stored on a cell, or null. */
function cellColumn(node: ExtraProps["node"]): number | null {
  const value = Number(node?.properties?.dataCol);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** Copy the table out as Markdown (links and code kept) or as CSV. */
function TableCopyActions({ table }: { table: ExtraProps["node"] }): React.ReactElement {
  const [copied, setCopied] = useState<"markdown" | "csv" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (format: "markdown" | "csv"): void => {
    if (!table) return;
    const text = format === "markdown" ? tableToMarkdown(table) : tableToCsv(table);
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(format))
      .catch(() => toast("Couldn't copy to the clipboard.", "error"));
  };
  const button = (format: "markdown" | "csv", label: string): React.ReactElement => {
    const done = copied === format;
    return (
      <button
        type="button"
        className="md-table-action"
        onClick={() => copy(format)}
        aria-label={done ? `Copied table as ${label}` : `Copy table as ${label}`}
        title={done ? "Copied" : `Copy table as ${label}`}
      >
        {done ? (
          <CheckIcon size={12} aria-hidden="true" />
        ) : (
          <CopyIcon size={12} aria-hidden="true" />
        )}
        <span>{done ? "Copied" : label}</span>
      </button>
    );
  };
  return (
    <div className="md-table-actions">
      {button("markdown", "Markdown")}
      {button("csv", "CSV")}
    </div>
  );
}

/** Count the body rows in a hast `<table>`, without rendering them. */
function tableBodyRowCount(node: ExtraProps["node"]): number {
  let rows = 0;
  for (const section of node?.children ?? []) {
    if (section.type !== "element" || section.tagName !== "tbody") continue;
    for (const row of section.children) {
      if (row.type === "element" && row.tagName === "tr") rows += 1;
    }
  }
  return rows;
}

function fileName(path: string): string {
  return (
    path
      .replace(/[?#].*$/, "")
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() ?? path
  );
}

type LocalImage = { path: string; url: string | null };

/**
 * An image in a reply. The webview can't load disk paths (or, by CSP, web
 * images), so local files are read through the app and anything that still
 * can't be shown becomes a link to it instead of a broken "?" icon.
 * Spans throughout: markdown images sit inside a <p>.
 */
function MarkdownImage({ src, alt }: { src?: string; alt?: string }): React.ReactElement | null {
  const paneId = useContext(PaneIdContext);
  const inline = src !== undefined && /^(data|blob):/i.test(src);
  const local = src && !inline && !isExternalHref(src) ? src : undefined;
  const [loaded, setLoaded] = useState<LocalImage | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  useEffect(() => {
    if (!local) return;
    let live = true;
    void readChatImage(local, paneId).then((url) => {
      if (live) setLoaded({ path: local, url });
    });
    return () => {
      live = false;
    };
  }, [local, paneId]);

  // Still streaming in, or a URL react-markdown's filter removed.
  if (!src) return alt ? <span className="md-img-alt">{alt}</span> : null;
  // Web images stay blocked (CSP: no tracking pixels from model output).
  const url = inline ? src : !local ? null : loaded?.path === local ? loaded.url : undefined;
  if (url === undefined) {
    return (
      <span className="md-img-loading" role="status">
        Loading image {fileName(src)}…
      </span>
    );
  }
  if (url === null || broken === url) {
    return (
      <span className="md-img-missing">
        Couldn't show image: <ExternalLink href={src}>{alt || fileName(src)}</ExternalLink>
      </span>
    );
  }
  return (
    <ImageCard
      inline
      className="md-img"
      src={url}
      alt={alt ?? ""}
      path={local}
      pathKind="url"
      caption={local ? alt || fileName(local) : undefined}
      title={local}
      onError={() => setBroken(url)}
    />
  );
}

/**
 * A numbered list. Replies show top-level steps as rows numbered by a CSS
 * counter; a list GG continues after a code block arrives as `start="4"`, so
 * the counter starts where the list does instead of restarting at 1.
 */
function StepList({
  start,
  children,
}: {
  start?: number;
  children?: React.ReactNode;
}): React.ReactElement {
  const first = typeof start === "number" && Number.isFinite(start) ? start : 1;
  return (
    <ol start={first === 1 ? undefined : first} style={{ counterReset: `step ${first - 1}` }}>
      {children}
    </ol>
  );
}

/**
 * Tables live inside their own horizontal scroller so the table itself can stay
 * a real `display: table` at 100% width — it then fills and re-flows with the
 * pane as it resizes, and only scrolls when its columns can't wrap any narrower.
 *
 * Every table sits in one `.md-table` card with copy actions (Markdown / CSV),
 * and sorts by a header click once it has a few rows. The /steroids candidates
 * table also folds to its top rows; a toggle under it reveals the rest or
 * folds it back. The card keeps one shape whether or not it folds, so a
 * streaming table isn't remounted (replaying its word fade-in and resetting
 * its scroll) when the toggle first appears.
 */
function MarkdownTable({
  children,
  className,
  node,
}: {
  children?: React.ReactNode;
  className?: string;
} & ExtraProps): React.ReactElement {
  const collapsible = useContext(CollapsibleTableContext);
  const [expanded, setExpanded] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [sort, setSort] = useState<TableSort | null>(null);
  const [now] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const captureHeight = useAnimatedHeight(rootRef, expanded);
  const panelId = useId();
  const totalRows = tableBodyRowCount(node);
  const foldable = collapsible && totalRows > COLLAPSED_TABLE_ROWS;
  const folded = foldable && !expanded;
  const sortable = totalRows >= SORTABLE_TABLE_ROWS;
  useEffect(() => {
    if (!revealing) return;
    const timer = setTimeout(() => setRevealing(false), TABLE_REVEAL_MS);
    return () => clearTimeout(timer);
  }, [revealing]);
  // First click sorts figures biggest/newest first and text A→Z, the second
  // reverses, the third restores the reply's own order.
  const sortContext = useMemo(
    () => ({
      sort,
      toggle: (column: number, kind: ColumnKind) =>
        setSort((current) => {
          const first = firstSortDirection(kind);
          if (current?.column !== column) return { column, kind, direction: first };
          if (current.direction === first) {
            return { column, kind, direction: first === "asc" ? "desc" : "asc" };
          }
          return null;
        }),
    }),
    [sort],
  );
  // `foldable` joins the toggle to the card as its footer; `expanded` marks the
  // unfolded state and `revealing` (briefly, after unfolding) lets the newly
  // shown rows rise in without replaying when a sort later moves rows.
  const classes = [
    "md-table",
    collapsible ? "md-table-collapsible" : "",
    foldable ? (folded ? "foldable folded" : "foldable expanded") : "",
    revealing ? "revealing" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div ref={rootRef} className={classes}>
      <TableCopyActions table={node} />
      <div className="md-table-scroll" id={panelId} tabIndex={0} role="region" aria-label="Table">
        <table className={className}>
          <TableClockContext.Provider value={now}>
            <TableSortContext.Provider value={sortable ? sortContext : null}>
              <TableFoldedContext.Provider value={folded}>{children}</TableFoldedContext.Provider>
            </TableSortContext.Provider>
          </TableClockContext.Provider>
        </table>
      </div>
      {foldable && (
        <button
          type="button"
          className="md-table-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => {
            captureHeight();
            setRevealing(!expanded);
            setExpanded(!expanded);
          }}
        >
          <CaretDownIcon className="md-table-toggle-icon" size={14} aria-hidden="true" />
          <span>
            {folded ? `Show all ${totalRows} repos` : `Show top ${COLLAPSED_TABLE_ROWS} only`}
          </span>
        </button>
      )}
    </div>
  );
}

const HEADER_ICON_GLYPHS: Readonly<Record<HeaderIcon, PhosphorIcon>> = {
  rank: HashIcon,
  repo: GitBranchIcon,
  package: PackageIcon,
  star: StarIcon,
  time: ClockIcon,
  fit: PuzzlePieceIcon,
  reason: LightbulbIcon,
  note: TextAlignLeftIcon,
  file: FileIcon,
  risk: WarningIcon,
  version: TagIcon,
};

/** The header's column icon (decorative; `data-icon` picks its hover motion). */
function ColumnIcon({ icon }: { icon: HeaderIcon | null }): React.ReactElement | null {
  if (!icon) return null;
  const Glyph = HEADER_ICON_GLYPHS[icon];
  return <Glyph className="md-th-icon" data-icon={icon} size={13} aria-hidden="true" />;
}

/**
 * A header cell, led by its column's icon. In a sortable table its label is a
 * button: the arrow shows the active direction, and an inactive column shows
 * a faint ⇅ on hover/focus.
 */
function TableHeaderCell({
  children,
  className,
  style,
  node,
}: {
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
} & ExtraProps): React.ReactElement {
  const sorting = useContext(TableSortContext);
  const column = cellColumn(node);
  const kind = cellKind(node);
  const icon = headerIcon(node ? hastText(node) : "", kind);
  if (!sorting || column === null) {
    return (
      <th className={className} style={style}>
        <span className="md-th-label">
          <ColumnIcon icon={icon} />
          <span>{children}</span>
        </span>
      </th>
    );
  }
  const direction = sorting.sort?.column === column ? sorting.sort.direction : null;
  const Icon =
    direction === "asc" ? ArrowUpIcon : direction === "desc" ? ArrowDownIcon : CaretUpDownIcon;
  return (
    <th
      className={className}
      style={style}
      aria-sort={
        direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined
      }
    >
      <button
        type="button"
        className="md-th-sort"
        data-sorted={direction ?? undefined}
        onClick={() => sorting.toggle(column, kind)}
      >
        <ColumnIcon icon={icon} />
        <span>{children}</span>
        <Icon className="md-th-sort-icon" size={12} weight="bold" aria-hidden="true" />
      </button>
    </th>
  );
}

/**
 * Table body: puts rows in the active sort order (matching each rendered row
 * to its hast row by position), then drops rows past the fold while folded.
 */
function MarkdownTableBody({
  children,
  node,
}: { children?: React.ReactNode } & ExtraProps): React.ReactElement {
  const folded = useContext(TableFoldedContext);
  const sort = useContext(TableSortContext)?.sort ?? null;
  if (!folded && !sort) return <tbody>{children}</tbody>;
  let rows = Children.toArray(children).filter(isValidElement);
  const hastRows = node ? childElements(node, "tr") : [];
  if (sort && hastRows.length === rows.length) {
    const keys = hastRows.map((row) => {
      const cell = childElements(row, "td")[sort.column];
      return cell ? sortKey(hastText(cell), sort.kind) : null;
    });
    const ordered = rows;
    rows = sortRowOrder(keys, sort.direction).flatMap((index) => {
      const row = ordered[index];
      return row ? [row] : [];
    });
  }
  return <tbody>{folded ? rows.slice(0, COLLAPSED_TABLE_ROWS) : rows}</tbody>;
}

/** Cells with at least this much text are sentences, not labels. */
const PROSE_CELL_CHARS = 24;

/** Insert `<wbr />` after each slash that has more path after it; text is unchanged. */
function breakAfterSlashes(text: string): React.ReactNode {
  if (!/[/\\]\S/.test(text)) return text;
  const parts = text.split(/(?<=[/\\])(?=\S)/);
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 && <wbr />}
    </Fragment>
  ));
}

/**
 * File paths in a table cell may break after a slash, so a long path wraps
 * onto a second line instead of pushing the table wider than a narrow pane. It
 * still never breaks mid-name. Reaches paths inside links, emphasis and the
 * streaming word spans as well as bare ones; code blocks are left alone.
 * Only `<wbr />` is inserted, so text, copy/paste and link targets are unchanged.
 */
function withPathBreaks(children: React.ReactNode): React.ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") return breakAfterSlashes(child);
    if (!isValidElement<{ children?: React.ReactNode }>(child)) return child;
    if (child.type === "pre" || child.type === PreBlock) return child;
    const inner = child.props.children;
    if (inner === undefined || inner === null) return child;
    return cloneElement(child, undefined, withPathBreaks(inner));
  });
}

/**
 * A body cell. Sentence-length cells get a readable minimum width
 * (`.md-cell-prose`) that relaxes in narrow panes, so tables fit instead of
 * scrolling sideways; short labels ("Low", "Done") keep their natural width.
 * Carried over from the parser and rehype-tables: `style` (GFM column
 * alignment), the column-kind class and the header label (`data-label`, which
 * the narrow-pane cards show beside the value).
 *
 * In the /steroids table, a number gets a thin bar scaled to the column's
 * largest value, a date reads relative ("3 days ago") with a freshness dot
 * and the full date on hover, and a licence is coloured by how freely the
 * code can be reused (table-licence.ts).
 */
function TableCell({
  children,
  className,
  style,
  node,
}: {
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
} & ExtraProps): React.ReactElement {
  const steroids = useContext(CollapsibleTableContext);
  const now = useContext(TableClockContext);
  const text = codeNodeText(children);
  const prose = text.length >= PROSE_CELL_CHARS;
  const kind = cellKind(node);
  const label = node?.properties?.dataLabel;
  const classes = [className, prose ? "md-cell-prose" : ""].filter(Boolean).join(" ");
  let content: React.ReactNode = withPathBreaks(children);
  if (steroids && kind === "date" && now !== null) {
    const relative = relativeDate(text, now);
    if (relative) {
      const date = text.trim();
      content = (
        <time className={`md-date md-date-${relative.freshness}`} dateTime={date} title={date}>
          <span className="md-fresh-dot" aria-hidden="true" />
          {relative.label}
        </time>
      );
    }
  }
  const tier =
    steroids && typeof label === "string" && isLicenceHeader(label) ? licenceTier(text) : null;
  if (tier) content = <span className={`md-licence md-licence-${tier}`}>{content}</span>;
  const ratio = Number(node?.properties?.dataRatio);
  const meter =
    steroids && kind === "num" && Number.isFinite(ratio) && ratio > 0 ? (
      <span className="md-meter" aria-hidden="true">
        <span
          className="md-meter-fill"
          style={{ width: `${Math.min(100, Math.round(ratio * 1000) / 10)}%` }}
        />
      </span>
    ) : null;
  return (
    <td
      className={classes || undefined}
      style={style}
      data-label={typeof label === "string" ? label : undefined}
    >
      {content}
      {meter}
    </td>
  );
}

/**
 * Select the word under a point, bypassing the host webview's selection
 * granularity. macOS WKWebView (what Tauri renders in) double-clicks a
 * preformatted block by *paragraph*, selecting the entire code block instead
 * of one word. We override that: resolve the caret at the click, expand to the
 * surrounding word, and set the selection ourselves. Returns false if we can't
 * resolve a caret (then the native behavior stands).
 */
function selectWordAtPoint(x: number, y: number): boolean {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretRangeFromPoint) {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) {
      node = r.startContainer;
      offset = r.startOffset;
    }
  } else if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) {
      node = p.offsetNode;
      offset = p.offset;
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent ?? "";
  if (!text) return false;
  // A "word" for code is a run of identifier characters; if the caret sits on a
  // non-word, non-space character, select the run of such symbols instead.
  const isWord = (c: string): boolean => /[A-Za-z0-9_$]/.test(c);
  const isSpace = (c: string): boolean => /\s/.test(c);
  let start = Math.min(offset, text.length);
  const cls = (c: string): 0 | 1 | 2 => (isSpace(c) ? 0 : isWord(c) ? 1 : 2);
  // Anchor on the character to the right of the caret, else the one to the left.
  const here = start < text.length ? text[start] : (text[start - 1] ?? "");
  const kind = cls(here);
  if (kind === 0) return false; // whitespace — let the default (collapse) stand
  if (start >= text.length) start = text.length - 1;
  let end = start;
  while (start > 0 && cls(text[start - 1]) === kind) start--;
  while (end < text.length && cls(text[end]) === kind) end++;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const sel = window.getSelection();
  if (!sel) return false;
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

/**
 * True once the surrounding Ken bubble has FINISHED streaming. While Ken is
 * still typing the prompt, this is false and the "Send to GG Coder" button is
 * withheld so the user can't fire a half-written prompt by accident. Defaults to
 * true so ordinary (non-streaming) renders — resumed history, GG Coder text —
 * always show the button. Provided by Markdown; consumed by PromptBlock.
 */
const PromptReadyContext = createContext(true);

type PendingPromptAction = KenPromptAction["type"];
type SaveDestinationKind = "new-draft" | "existing-phase";

interface SaveDraftState {
  preview: KenPromptSavePreview;
  destination: SaveDestinationKind;
  phaseId: string;
  title: string;
}

function pendingPromptLabel(action: PendingPromptAction): string {
  if (action === "send-fresh") return "Starting a new session…";
  if (action === "prepare-save") return "Loading Project Notes…";
  if (action === "commit-save") return "Saving to Project Notes…";
  return "Continuing here…";
}

const PromptSendContext = createContext<((text: string) => Promise<boolean>) | null>(null);

/** Ken's dispatcher (Local Fork) owns prompt actions when mounted; otherwise
 * fall back to upstream's single send button (PromptSendProvider / sendPrompt). */
function PromptBlock({ body }: { body: string }): React.ReactElement {
  const dispatcher = useContext(KenPromptActionContext);
  return dispatcher ? <KenPromptBlock body={body} /> : <SendPromptBlock body={body} />;
}

function SendPromptBlock({ body }: { body: string }): React.ReactElement {
  const ready = useContext(PromptReadyContext);
  const onSend = useContext(PromptSendContext);
  const [sent, setSent] = useState(false);
  const send = useCallback(() => {
    const text = body.replace(/\n$/, "").trim();
    if (!text) return;
    // Route through App so it can render the shimmering "Sent to GG Coder" user
    // bubble; fall back to a direct send if no handler is provided. Stays "Sent"
    // (disabled) afterward so the user can see it landed and can't double-fire.
    // A send that failed re-enables the button so the prompt isn't lost.
    setSent(true);
    const delivered = onSend
      ? onSend(text)
      : sendPrompt(text).then(
          () => true,
          () => {
            toast(`Couldn't send the prompt to ${PRODUCT_DISPLAY_NAME}. Try again.`, "error");
            return false;
          },
        );
    void delivered.then((ok) => {
      if (!ok) setSent(false);
    });
  }, [body, onSend]);
  // A chat card, like a PR card: what it is, the prompt, then the action.
  return (
    <div className="chat-card ken-prompt" role="group" aria-label="Prompt for GG Coder">
      <div className="chat-card-head">
        <ArrowElbowDownLeftIcon size={14} aria-hidden="true" />
        <span>Prompt for GG Coder</span>
      </div>
      <div className="chat-card-text">{body.replace(/\n$/, "")}</div>
      {ready && (
        <div className="chat-card-foot">
          {sent ? (
            <span className="chat-card-state" role="status">
              <CheckIcon size={12} aria-hidden="true" /> <b>{`Sent to ${PRODUCT_DISPLAY_NAME}`}</b>
            </span>
          ) : (
            <>
              <span className="chat-card-state">Ken's suggestion</span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={send}
                title={`Send this prompt to ${PRODUCT_DISPLAY_NAME}`}
              >
                {`Send to ${PRODUCT_DISPLAY_NAME}`}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A complete Ken prompt with one primary action and two guarded destinations. */
function KenPromptBlock({ body }: { body: string }): React.ReactElement {
  const ready = useContext(PromptReadyContext);
  const dispatcher = useContext(KenPromptActionContext);
  const panelId = useId();
  const continueButtonRef = useRef<HTMLButtonElement>(null);
  const newSessionButtonRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const phaseSelectRef = useRef<HTMLSelectElement>(null);
  const actionLockRef = useRef(false);
  const [continued, setContinued] = useState(false);
  const [pending, setPending] = useState<PendingPromptAction | null>(null);
  const [saveDraft, setSaveDraft] = useState<SaveDraftState | null>(null);
  const [failedAction, setFailedAction] = useState<KenPromptAction | null>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [copyStatus, setCopyStatus] = useState<"idle" | "pending" | "success" | "error">("idle");
  const copyLockRef = useRef(false);
  const copyPrompt = async () => {
    if (copyLockRef.current) return;
    copyLockRef.current = true;
    setCopyStatus("pending");
    try {
      await navigator.clipboard.writeText(body.replace(/\n$/, ""));
      setCopyStatus("success");
    } catch {
      setCopyStatus("error");
    } finally {
      copyLockRef.current = false;
    }
  };
  const copyLabel = copyStatus === "pending" ? "Copying prompt…" : "Copy prompt";
  const prompt = useMemo(() => normalizeKenPrompt(body), [body]);

  const focusAction = useCallback(
    (action: PendingPromptAction) => {
      window.setTimeout(() => {
        if (action === "send-current") continueButtonRef.current?.focus();
        else if (action === "send-fresh") newSessionButtonRef.current?.focus();
        else if (action === "prepare-save") saveButtonRef.current?.focus();
        else if (saveDraft?.destination === "new-draft") titleInputRef.current?.focus();
        else phaseSelectRef.current?.focus();
      }, 0);
    },
    [saveDraft?.destination],
  );

  const closeSaveEditor = useCallback((returnFocus: boolean) => {
    setSaveDraft(null);
    setFailedAction(null);
    setError("");
    if (returnFocus) queueMicrotask(() => saveButtonRef.current?.focus());
  }, []);

  const runAction = useCallback(
    async (action: KenPromptAction): Promise<KenPromptActionResult | null> => {
      if (!dispatcher || (!prompt && action.type !== "send-fresh") || actionLockRef.current)
        return null;
      actionLockRef.current = true;
      setPending(action.type);
      setFailedAction(null);
      setError("");
      setAnnouncement("");
      try {
        const result = await dispatcher.dispatch(action);
        if (result.status === "failed") {
          if (result.preview) {
            setSaveDraft((current) =>
              current
                ? {
                    ...current,
                    preview: result.preview!,
                    phaseId: result.preview!.destinations.some(
                      (destination) => destination.phaseId === current.phaseId,
                    )
                      ? current.phaseId
                      : (result.preview!.destinations[0]?.phaseId ?? ""),
                  }
                : current,
            );
          }
          setFailedAction(action);
          setError(result.message);
          focusAction(action.type);
        }
        return result;
      } catch {
        setFailedAction(action);
        setError("The prompt action failed. Your prompt is still available. Try again.");
        focusAction(action.type);
        return null;
      } finally {
        actionLockRef.current = false;
        setPending(null);
      }
    },
    [dispatcher, focusAction, prompt],
  );

  const sendCurrent = useCallback(async () => {
    const result = await runAction({ type: "send-current", prompt });
    if (result?.status === "sent") {
      setContinued(true);
      setAnnouncement("Continued here.");
    }
  }, [prompt, runAction]);

  const sendFresh = useCallback(async () => {
    const result = await runAction({ type: "send-fresh", prompt: body.replace(/\n$/, "") });
    if (result?.status === "sent") {
      setSaveDraft(null);
      setAnnouncement("Started in new session.");
    }
  }, [body, runAction]);

  const prepareSave = useCallback(async () => {
    const result = await runAction({ type: "prepare-save", prompt });
    if (result?.status !== "preview") return;
    const recommendation = result.preview.recommendedDestination;
    setSaveDraft({
      preview: result.preview,
      destination: recommendation?.kind ?? "new-draft",
      phaseId:
        recommendation?.kind === "existing-phase"
          ? recommendation.phaseId
          : (result.preview.destinations[0]?.phaseId ?? ""),
      title: result.preview.suggestedTitle,
    });
    queueMicrotask(() => titleInputRef.current?.focus());
  }, [prompt, runAction]);

  const commitSave = useCallback(async () => {
    if (!saveDraft) return;
    const title = saveDraft.title.trim();
    if (saveDraft.destination === "new-draft" && !title) {
      setFailedAction(null);
      setError("Enter a title for the new draft.");
      queueMicrotask(() => titleInputRef.current?.focus());
      return;
    }
    const selected = saveDraft.preview.destinations.find(
      (destination) => destination.phaseId === saveDraft.phaseId,
    );
    if (saveDraft.destination === "existing-phase" && !selected) {
      setFailedAction(null);
      setError("Choose an existing phase.");
      queueMicrotask(() => phaseSelectRef.current?.focus());
      return;
    }
    const result = await runAction({
      type: "commit-save",
      prompt,
      target:
        saveDraft.destination === "new-draft"
          ? { kind: "new-draft", title }
          : {
              kind: "existing-phase",
              phaseId: selected!.phaseId,
              title: selected!.title,
              expectedSourcePrompt: selected!.sourcePrompt,
            },
    });
    if (result?.status === "saved") {
      setSaveDraft(null);
      setAnnouncement(`Saved to ${result.title}.`);
    }
  }, [prompt, runAction, saveDraft]);

  const retryFailedAction = useCallback(() => {
    if (!failedAction) {
      if (saveDraft) void commitSave();
      return;
    }
    if (failedAction.type === "send-current") void sendCurrent();
    else if (failedAction.type === "send-fresh") void sendFresh();
    else if (failedAction.type === "prepare-save") void prepareSave();
    else void commitSave();
  }, [commitSave, failedAction, prepareSave, saveDraft, sendCurrent, sendFresh]);

  const disabled = pending !== null;
  const currentSessionBlockedReason = dispatcher?.blockedReason?.("send-current") ?? null;
  const freshSessionBlockedReason = dispatcher?.blockedReason?.("send-fresh") ?? null;
  const selectedPhase = saveDraft?.preview.destinations.find(
    (destination) => destination.phaseId === saveDraft.phaseId,
  );
  const replacement =
    saveDraft?.destination === "existing-phase" && Boolean(selectedPhase?.sourcePrompt);

  return (
    <div className="ken-prompt-block" aria-busy={pending !== null}>
      <pre className="ken-prompt-body">{body.replace(/\n$/, "")}</pre>
      {ready && dispatcher && (
        <>
          <div className="ken-prompt-actions">
            <button
              ref={continueButtonRef}
              type="button"
              className={`ken-prompt-send${continued ? " sent" : ""}`}
              onClick={() => void sendCurrent()}
              disabled={disabled || continued || currentSessionBlockedReason !== null}
              title={currentSessionBlockedReason ?? undefined}
            >
              {continued ? (
                <CheckIcon size={12} aria-hidden="true" />
              ) : (
                <ArrowElbowDownLeftIcon size={12} aria-hidden="true" />
              )}
              {continued ? "Continued" : "Continue here"}
            </button>
            <button
              ref={newSessionButtonRef}
              type="button"
              className="ken-prompt-action"
              onClick={() => void sendFresh()}
              disabled={disabled || freshSessionBlockedReason !== null}
              title={freshSessionBlockedReason ?? undefined}
            >
              <PlusIcon size={14} aria-hidden="true" />
              New session
            </button>
            <div className="ken-prompt-local-actions">
              <button
                ref={saveButtonRef}
                type="button"
                className="ken-prompt-action"
                aria-expanded={saveDraft !== null}
                aria-controls={`${panelId}-save`}
                onClick={() => void prepareSave()}
                disabled={disabled}
              >
                <FilePlusIcon size={14} aria-hidden="true" />
                Save to Notes
              </button>
              <button
                type="button"
                className="ken-prompt-action ken-prompt-copy"
                aria-label={copyLabel}
                title={copyLabel}
                disabled={copyStatus === "pending"}
                onClick={() => void copyPrompt()}
              >
                {copyStatus === "success" ? (
                  <CheckIcon size={14} aria-hidden="true" />
                ) : (
                  <CopyIcon size={14} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
          {copyStatus === "success" && (
            <p className="ken-prompt-success" role="status">
              Prompt copied.
            </p>
          )}
          {copyStatus === "error" && (
            <div className="ken-prompt-error" role="alert">
              Could not copy prompt. Try Copy again or select the prompt text manually.
            </div>
          )}

          {saveDraft && (
            <div
              id={`${panelId}-save`}
              className="ken-prompt-action-panel"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                closeSaveEditor(true);
              }}
            >
              <form
                className="ken-prompt-save-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void commitSave();
                }}
              >
                <fieldset disabled={disabled}>
                  <legend>Save to Project Notes</legend>
                  <label className="ken-prompt-radio">
                    <input
                      type="radio"
                      name={`${panelId}-destination`}
                      checked={saveDraft.destination === "new-draft"}
                      onChange={() =>
                        setSaveDraft((current) =>
                          current ? { ...current, destination: "new-draft" } : current,
                        )
                      }
                    />
                    New draft
                  </label>
                  <div className="ken-prompt-save-field">
                    <label htmlFor={`${panelId}-title`}>Draft title</label>
                    <input
                      ref={titleInputRef}
                      id={`${panelId}-title`}
                      value={saveDraft.title}
                      maxLength={KEN_PROMPT_TITLE_MAX_LENGTH}
                      required={saveDraft.destination === "new-draft"}
                      disabled={saveDraft.destination !== "new-draft" || disabled}
                      onChange={(event) =>
                        setSaveDraft((current) =>
                          current ? { ...current, title: event.target.value } : current,
                        )
                      }
                    />
                  </div>
                  <label className="ken-prompt-radio">
                    <input
                      type="radio"
                      name={`${panelId}-destination`}
                      checked={saveDraft.destination === "existing-phase"}
                      disabled={saveDraft.preview.destinations.length === 0}
                      onChange={() =>
                        setSaveDraft((current) =>
                          current ? { ...current, destination: "existing-phase" } : current,
                        )
                      }
                    />
                    Existing phase
                  </label>
                  <div className="ken-prompt-save-field">
                    <label htmlFor={`${panelId}-phase`}>Phase destination</label>
                    <select
                      ref={phaseSelectRef}
                      id={`${panelId}-phase`}
                      value={saveDraft.phaseId}
                      disabled={
                        saveDraft.destination !== "existing-phase" ||
                        saveDraft.preview.destinations.length === 0 ||
                        disabled
                      }
                      onChange={(event) =>
                        setSaveDraft((current) =>
                          current ? { ...current, phaseId: event.target.value } : current,
                        )
                      }
                    >
                      {saveDraft.preview.destinations.map((destination) => (
                        <option key={destination.phaseId} value={destination.phaseId}>
                          {destination.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </fieldset>

                <p className="ken-prompt-destination-preview">
                  {saveDraft.destination === "new-draft"
                    ? `New draft: ${saveDraft.title.trim() || "Untitled"}`
                    : `Phase: ${selectedPhase?.title ?? "Choose a phase"}`}
                </p>
                {replacement && (
                  <p className="ken-prompt-replacement">
                    This replaces the prompt currently saved in {selectedPhase?.title}.
                  </p>
                )}
                <div className="ken-prompt-preview">
                  <strong>Prompt preview</strong>
                  <pre>{saveDraft.preview.prompt}</pre>
                </div>
                <div className="ken-prompt-save-actions">
                  <button type="submit" disabled={disabled}>
                    {replacement ? "Replace saved prompt" : "Save prompt"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSaveDraft(null);
                      setFailedAction(null);
                      setError("");
                      queueMicrotask(() => saveButtonRef.current?.focus());
                    }}
                    disabled={disabled}
                  >
                    Back
                  </button>
                </div>
              </form>
            </div>
          )}

          {pending && (
            <p className="ken-prompt-pending" role="status">
              {pendingPromptLabel(pending)}
            </p>
          )}
          {announcement && (
            <p className="ken-prompt-success" role="status">
              {announcement}
            </p>
          )}
          {error && (
            <div className="ken-prompt-error" role="alert">
              <span>{error}</span>
              <button type="button" onClick={retryFailedAction} disabled={disabled}>
                Try again
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Dispatch for ReactMarkdown's `pre` override. Hook-free so the branch is safe:
 * a ```prompt fence (Ken's runnable-prompt contract) renders as a PromptBlock
 * with a "Send to GG Coder" button; everything else is a normal CodeBlock.
 */
function PreBlock({
  children,
  node,
}: { children?: React.ReactNode } & ExtraProps): React.ReactElement {
  const language = codeLanguage(children);
  if (language === "prompt") {
    return <PromptBlock body={codeNodeText(children)} />;
  }
  return <CodeBlock label={fenceFileName(node) ?? language ?? undefined}>{children}</CodeBlock>;
}

/** The file name from a fence's info string (```ts src/index.ts), if any. */
function fenceFileName(node: ExtraProps["node"]): string | null {
  const code = node?.children.find((child) => child.type === "element" && child.tagName === "code");
  const meta = (code?.data as { meta?: unknown } | undefined)?.meta;
  if (typeof meta !== "string") return null;
  const name = meta.trim().split(/\s+/)[0];
  return name ? name : null;
}

/** The margin mark for an added, changed or removed diff line. */
function DiffMark({ line }: { line: string }): React.ReactElement {
  const removed = line.startsWith("-");
  const label = removed ? "Removed line" : line.startsWith("!") ? "Changed line" : "Added line";
  return (
    <span
      className={`diff-mark clk-diff-mark${removed ? " clk-diff-mark-minus" : ""}`}
      role="img"
      aria-label={label}
    />
  );
}

/**
 * A `diff` block with one span per coloured line, so added/removed lines keep
 * their tint (and a folded preview leaves the hidden lines unmounted). Added
 * and removed lines also get a margin mark, so colour is never the only cue.
 */
function DiffLines({ text }: { text: string }): React.ReactElement {
  const lines = text.split("\n");
  return (
    <code className="hljs language-diff">
      {lines.map((line, index) => {
        const kind = diffLineKind(line);
        const newline = index < lines.length - 1 ? "\n" : "";
        // Preview lines are static and positional, so the index is a stable key.
        if (kind === "meta") {
          // Hunk headers colour only the `@@ … @@` match, like highlight.js.
          const end = diffMetaEnd(line) ?? line.length;
          return (
            <Fragment key={index}>
              <span className="hljs-meta">{line.slice(0, end)}</span>
              {line.slice(end) + newline}
            </Fragment>
          );
        }
        return kind ? (
          <Fragment key={index}>
            {(kind === "addition" || kind === "deletion") && <DiffMark line={line} />}
            <span className={`hljs-${kind}`}>{line}</span>
            {newline}
          </Fragment>
        ) : (
          <Fragment key={index}>{line + newline}</Fragment>
        );
      })}
    </code>
  );
}

/**
 * A fenced code block wrapped with a hover-revealed copy button. The raw text
 * is read from the rendered `<pre>` (so it includes the exact code, minus the
 * syntax-highlight markup). Double-click is handled manually (see
 * `selectWordAtPoint`) so it grabs one word, not the whole block.
 */
function CodeBlock({
  children,
  label,
}: {
  children?: React.ReactNode;
  label?: string;
}): React.ReactElement {
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const blockRef = useRef<HTMLDivElement>(null);

  // Raw text drives both the copy fallback and the fold decision. The rendered
  // `children` is the highlighted tree; while folded we deliberately do NOT
  // mount it, so a thousand-line dump costs seven lines of DOM instead of a
  // thousand highlighted spans. That withheld markup is the memory win.
  const text = codeNodeText(children);
  const captureHeight = useAnimatedHeight(blockRef, expanded, expanded ? text : undefined);
  const collapsible = shouldCollapseCode(text);
  const folded = collapsible && !expanded;
  const { preview, hiddenLines } = collapsedCode(text);
  const diff = isDiffLanguage(codeLanguage(children));

  const copy = useCallback(() => {
    // Read the full source, not the folded preview, so copying a collapsed
    // block still yields the whole thing.
    const rendered = preRef.current?.innerText ?? "";
    const value = text || rendered;
    if (!value) return;
    void navigator.clipboard
      .writeText(value.replace(/\n$/, ""))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => toast("Couldn't copy to the clipboard.", "error"));
  }, [text]);

  return (
    <div
      ref={blockRef}
      className={`code-block clk-code-plate-enamel clk-code-plate-rim${folded ? " folded" : ""}${label ? " has-tab" : ""}${diff ? " code-diff" : ""}`}
    >
      {label && <span className="code-tab clk-code-tab">{label}</span>}
      <button
        type="button"
        className="code-copy"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
      >
        {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
        {copied ? "Copied" : "Copy"}
      </button>
      <pre
        ref={preRef}
        onDoubleClick={(e) => {
          if (selectWordAtPoint(e.clientX, e.clientY)) e.preventDefault();
        }}
      >
        {diff ? (
          <DiffLines text={(folded ? preview : text).replace(/\n$/, "")} />
        ) : folded ? (
          preview
        ) : (
          children
        )}
      </pre>
      {collapsible && (
        <button
          type="button"
          className="code-expand"
          onClick={() => {
            captureHeight();
            setExpanded(!expanded);
          }}
        >
          {folded ? `Show full output (${hiddenLines} more lines)` : "Show less"}
        </button>
      )}
    </div>
  );
}

/**
 * Split markdown into top-level blocks (headings, paragraphs, code blocks,
 * lists, etc.) using marked's lexer. Each block becomes a separately memoized
 * component so that during streaming, only the last (active) block re-parses
 * — earlier completed blocks hit React.memo and skip re-rendering entirely.
 *
 * This is the technique used by Vercel Streamdown, Cline, and the Vercel AI
 * SDK cookbook. It reduces per-token cost from O(message_length) to O(block_length).
 */
function parseMarkdownIntoBlocks(markdown: string): string[] {
  try {
    const tokens = marked.lexer(markdown);
    let offset = 0;
    return tokens.flatMap((token) => {
      // marked normalizes CRLF/CR before lexing. Recover each token's original
      // source span so runnable prompt text never inherits that normalization.
      const start = offset;
      for (let index = 0; index < token.raw.length; index++, offset++) {
        if (markdown[offset] === "\r" && markdown[offset + 1] === "\n") offset++;
      }
      const raw = markdown.slice(start, offset);
      const end = promptClosingFenceEnd(raw);
      // marked rejects trailing tabs that the renderer accepts on closing fences.
      // Split there so later prompts cannot inherit this prompt's ready state.
      if (end !== null && raw.slice(end).trim()) {
        return [raw.slice(0, end), ...parseMarkdownIntoBlocks(raw.slice(end))];
      }
      return [raw];
    });
  } catch {
    return [markdown];
  }
}

/**
 * Whether a marked block's raw text is a COMPLETE ```prompt fence (closing ```
 * present), as opposed to one still being streamed. marked auto-closes an open
 * fence into a code token at EOF, so require a standalone closing line with at
 * least as many backticks as the opener. This reveals the prompt actions when
 * this prompt finishes, not when Ken's whole reply ends.
 */
function isPromptBlockComplete(raw: string): boolean {
  return promptClosingFenceEnd(raw) !== null;
}

function promptClosingFenceEnd(raw: string): number | null {
  return promptSourceFence(raw)?.end ?? null;
}

function promptSourceFence(raw: string): { body: string; end: number } | null {
  const opening = /^ {0,3}(`{3,})[ \t]*prompt\b[^\r\n]*(?:\r\n|\r|\n)/i.exec(raw);
  if (!opening) return null;
  const body = raw.slice(opening[0].length);
  for (const closing of body.matchAll(/(?:^|\r\n|\r|\n) {0,3}(`{3,})[ \t]*(?=\r|\n|$)/g)) {
    if (closing[1].length >= opening[1].length) {
      return {
        body: body.slice(0, closing.index),
        end: opening[0].length + closing.index + closing[0].length,
      };
    }
  }
  return null;
}

// rehype-tables reads whole text nodes, so it runs before words are split.
const ANIMATED_PLUGINS = [rehypeHighlight, rehypeArrows, rehypeTables, rehypeAnimateWords];
/**
 * How long a block keeps its word spans after a newer block starts below it.
 * Covers the reveal catching up plus the word fade (`--dur-row`, 220ms), so the
 * last words of a finished paragraph finish fading instead of snapping solid.
 */
const WORD_FADE_HOLD_MS = 450;
const PLUGINS = [rehypeHighlight, rehypeArrows, rehypeTables];
const COMPONENTS = {
  a: ExternalLink,
  img: MarkdownImage,
  ol: StepList,
  pre: PreBlock,
  // Fork: MarkdownTable is upstream's scroll wrapper plus the shared table card
  // (copy, sorting) and /steroids folding.
  table: MarkdownTable,
  tbody: MarkdownTableBody,
  th: TableHeaderCell,
  td: TableCell,
};

const MemoizedMarkdownBlock = memo(
  function MarkdownBlock({
    content,
    promptReady,
    animate,
    collapseTable,
  }: {
    content: string;
    promptReady: boolean;
    animate: boolean;
    collapseTable: boolean;
  }): React.ReactElement {
    const normalized = content.replace(/^\n+|\n+$/g, "");
    const sourceFence = promptSourceFence(content);
    if (sourceFence && promptReady) {
      return (
        <PromptReadyContext.Provider value={true}>
          <PromptBlock body={`${sourceFence.body}\n`} />
        </PromptReadyContext.Provider>
      );
    }
    return (
      <PromptReadyContext.Provider value={promptReady}>
        <CollapsibleTableContext.Provider value={collapseTable}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={animate ? ANIMATED_PLUGINS : PLUGINS}
            components={COMPONENTS}
            urlTransform={markdownUrlTransform}
          >
            {normalized}
          </ReactMarkdown>
        </CollapsibleTableContext.Provider>
      </PromptReadyContext.Provider>
    );
  },
  (prev, next) =>
    prev.content === next.content &&
    prev.promptReady === next.promptReady &&
    prev.animate === next.animate &&
    prev.collapseTable === next.collapseTable,
);

/**
 * Renders assistant text as GitHub-flavored markdown with syntax-highlighted
 * fenced code blocks. Mirrors the TUI's Markdown.tsx role in the web build.
 *
 * Splits the text into top-level blocks via marked.lexer() and memoizes each
 * block individually. During streaming, when text_delta grows the last
 * paragraph, only that paragraph re-parses — all earlier blocks (finished
 * code blocks, completed paragraphs) hit memo() and bail out.
 */
export const Markdown = memo(function Markdown({
  children,
  animate = false,
  contentRef,
}: Props): React.ReactElement {
  const blocks = useMemo(() => parseMarkdownIntoBlocks(children), [children]);
  const [rowExpanded, setRowExpanded] = useState(false);
  const ownRootRef = useRef<HTMLDivElement>(null);
  const rootRef = contentRef ?? ownRootRef;
  const captureHeight = useAnimatedHeight(rootRef, rowExpanded, rowExpanded ? children : undefined);
  // Oversized content mounts only its leading blocks. Fenced-code folding above
  // handles one huge block; this handles the other shape, hundreds of ordinary
  // blocks in a single row, which no per-block rule would catch.
  const visibleCount = useMemo(() => visibleBlockCount(blocks), [blocks]);
  const rowFolded = !rowExpanded && visibleCount < blocks.length;
  const visible = rowFolded ? blocks.slice(0, visibleCount) : blocks;
  const lastIndex = visible.length - 1;
  // Blocks from `spanFrom` on carry word spans while the row animates. A block
  // that stops being the last one keeps them for WORD_FADE_HOLD_MS, so its
  // final words finish fading; dropping them at once cut those fades short and
  // the words snapped solid at the end of every paragraph. Blocks already on
  // screen at mount (history) never get spans.
  const [spanFrom, setSpanFrom] = useState(() => Math.max(0, lastIndex));
  const holdTimers = useRef(new Set<number>());
  useEffect(() => {
    if (!animate || lastIndex <= spanFrom) return;
    const timer = window.setTimeout(() => {
      holdTimers.current.delete(timer);
      setSpanFrom((prev) => Math.max(prev, lastIndex));
    }, WORD_FADE_HOLD_MS);
    holdTimers.current.add(timer);
    // Not cleared on the next block: each finished block gets its full hold.
  }, [animate, lastIndex, spanFrom]);
  useEffect(() => {
    const timers = holdTimers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  return (
    <div ref={rootRef} className="markdown">
      {visible.map((block, index) =>
        // The /steroids marker only tags the table after it; it is never shown
        // (unrendered HTML comments otherwise print as literal text).
        block.trim() === STEROIDS_COLLAPSIBLE_TABLE_MARKER ? null : (
          // A ```prompt block reveals its "Send to GG Coder" button as soon as ITS
          // own closing fence arrives (per-block), not when the whole reply ends —
          // so the button shows right after Ken finishes the prompt even if he
          // keeps talking after it.
          <MemoizedMarkdownBlock
            key={index}
            content={block}
            promptReady={isPromptBlockComplete(block)}
            // Only the trailing block is still growing; the ones just above it
            // keep their spans briefly so their last words finish fading. Older
            // blocks stay memoized and span-free.
            animate={animate && index >= spanFrom}
            collapseTable={
              index > 0 && visible[index - 1].trim() === STEROIDS_COLLAPSIBLE_TABLE_MARKER
            }
          />
        ),
      )}
      {rowFolded && (
        <button
          type="button"
          className="code-expand"
          onClick={() => {
            captureHeight();
            setRowExpanded(true);
          }}
        >
          {`Show full output (${blocks.length - visibleCount} more blocks)`}
        </button>
      )}
    </div>
  );
});

/** Typed action boundary for every completed Ken prompt fence. */
export { KenPromptActionProvider } from "./ken-prompt-context";

/** Provider for the upstream send-button click handler (used when no Ken
 * prompt dispatcher is mounted). */
export const PromptSendProvider = PromptSendContext.Provider;
