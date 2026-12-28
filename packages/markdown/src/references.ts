import { splitColumnsSource } from "./columns";

export interface RewrittenReferences {
  markdown: string;
  referenceCount: number;
}

export function rewriteMarkdownReferenceTarget(
  target: string,
  previousPath: string,
  nextPath: string,
  sourcePath?: string
): string | null {
  const previous = normalizeReferencePath(previousPath);
  const next = normalizeReferencePath(nextPath);
  if (previous === null || next === null) return null;
  return rewriteReferenceTarget(target, previous, next, sourcePath, true);
}

export function rewriteMarkdownReferences(
  markdown: string,
  previousPath: string,
  nextPath: string,
  sourcePath?: string
): RewrittenReferences {
  const previous = normalizeReferencePath(previousPath);
  const next = normalizeReferencePath(nextPath);
  if (previous === null || next === null) return { markdown, referenceCount: 0 };

  let iconCount = 0;
  const withIcon = rewriteFrontmatterIcon(markdown, previous, next, () => {
    iconCount += 1;
  });
  const body = rewriteReferenceTargets(
    withIcon,
    (target, { encodeWhitespace }) =>
      rewriteReferenceTarget(target, previous, next, sourcePath, encodeWhitespace),
    (label) => repairedLinkLabel(label, previous, next)
  );
  return { markdown: body.markdown, referenceCount: iconCount + body.referenceCount };
}

/**
 * Keeps the relative links and assets of Markdown working when it moves from
 * one document to another. `exists` answers for workspace-root paths.
 */
export function rebaseMarkdownReferences(
  markdown: string,
  sourcePath: string,
  targetPath: string,
  exists: (path: string) => boolean
): RewrittenReferences {
  const sourceDirectory = directoryName(sourcePath);
  const targetDirectory = directoryName(targetPath);
  if (sourceDirectory === targetDirectory) return { markdown, referenceCount: 0 };

  return rewriteReferenceTargets(markdown, (target, reference) =>
    rebasedReferenceTarget(target, reference, sourceDirectory, targetDirectory, exists)
  );
}

interface ReferenceSyntax {
  /** The Markdown form cannot hold spaces, so they are URL-encoded. */
  encodeWhitespace: boolean;
  /** Images and `![[file]]` embeds never fall back to a workspace-root path. */
  embed: boolean;
}

type ReferenceMapper = (target: string, reference: ReferenceSyntax) => string | null;

function rewriteReferenceTargets(
  markdown: string,
  mapTarget: ReferenceMapper,
  mapLabel: (label: string) => string = (label) => label
): RewrittenReferences {
  let referenceCount = 0;
  const rewriteText = (text: string): string => {
    let rewritten = text.replace(
      // An optional <...> destination, then text with one level of parentheses,
      // so `<image (23).png>` and `image (23).png` are read whole.
      /(!?)\[([^\]\n]*)\]\(((?:<[^>\n]*>)?(?:[^()\n]|\([^()\n]*\))*)\)/gu,
      (match, imagePrefix: string, label: string, destinationBody: string) => {
        const destination = rewriteDestinationBody(destinationBody, Boolean(imagePrefix), mapTarget);
        if (!destination.changed) return match;
        referenceCount += 1;
        return `${imagePrefix}[${imagePrefix ? label : mapLabel(label)}](${destination.value})`;
      }
    );

    rewritten = rewritten.replace(
      /(!?\[\[)([^\]|#\n]+)(#[^\]\n]*)?(\|[^\]\n]*)?(\]\])/gu,
      (match, opening: string, target: string, fragment: string | undefined, alias: string | undefined, closing: string) => {
        const mapped = mapTarget(target.trim(), {
          encodeWhitespace: false,
          embed: opening.startsWith("!")
        });
        if (!mapped) return match;
        referenceCount += 1;
        return `${opening}${mapped}${fragment ?? ""}${alias ?? ""}${closing}`;
      }
    );

    rewritten = rewritten.replace(
      /(\bhref\s*=\s*["'])([^"']+)(["'])/giu,
      (match, opening: string, target: string, closing: string) => {
        const mapped = mapTarget(target, { encodeWhitespace: true, embed: false });
        if (!mapped) return match;
        referenceCount += 1;
        return `${opening}${mapped}${closing}`;
      }
    );

    rewritten = rewritten.replace(
      /^(\s{0,3}\[[^\]\n]+\]:\s*)(<[^>\n]+>|\S+)(.*)$/gmu,
      (match, opening: string, target: string, suffix: string) => {
        const wrapped = target.startsWith("<") && target.endsWith(">");
        const rawTarget = wrapped ? target.slice(1, -1) : target;
        const mapped = mapTarget(rawTarget, { encodeWhitespace: true, embed: false });
        if (!mapped) return match;
        referenceCount += 1;
        return `${opening}${wrapped ? `<${mapped}>` : mapped}${suffix}`;
      }
    );

    return rewritten;
  };

  const rewritten = rewriteOutsideCode(markdown, rewriteText);
  return { markdown: rewritten, referenceCount };
}

function rebasedReferenceTarget(
  target: string,
  { encodeWhitespace, embed }: ReferenceSyntax,
  sourceDirectory: string,
  targetDirectory: string,
  exists: (path: string) => boolean
): string | null {
  // Workspace-root forms and other sites do not depend on the document.
  if (!target || /^(?:[#/?]|\.assets\/|[a-z][a-z\d+.-]*:)/iu.test(target)) return null;

  const suffixIndex = firstSuffixIndex(target);
  const rawPath = suffixIndex === -1 ? target : target.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : target.slice(suffixIndex);
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    // A bare `%` is part of the name.
  }

  const resolves = (path: string) => exists(path) || exists(`${path}.md`);
  const fromSource = normalizeReferencePath(joinReferencePath(sourceDirectory, decodedPath));
  let destination: string | null = null;
  if (fromSource !== null && (embed || /^\.\.?(?:\/|$)/u.test(decodedPath) || resolves(fromSource))) {
    destination = fromSource;
  } else {
    // A workspace-root path keeps working unless the new folder has its own
    // document by that name.
    const fromRoot = normalizeReferencePath(decodedPath);
    const fromTarget = normalizeReferencePath(joinReferencePath(targetDirectory, decodedPath));
    if (fromRoot && fromTarget && fromTarget !== fromRoot && resolves(fromRoot) && resolves(fromTarget)) {
      destination = fromRoot;
    }
  }
  if (destination === null) return null;

  const relative = relativeReferencePath(targetDirectory, destination);
  const path = /^(?:\.|\.\.(?:\/\.\.)*)$/u.test(relative)
    ? `/${destination}`
    : rawPath.startsWith("./") && !relative.startsWith("../") ? `./${relative}` : relative;
  if (path === decodedPath) return null;
  return `${encodedReferencePath(path, rawPath, encodeWhitespace)}${suffix}`;
}

function encodedReferencePath(path: string, writtenPath: string, encodeWhitespace: boolean): string {
  return /%[0-9a-f]{2}/iu.test(writtenPath) || (encodeWhitespace && /\s/u.test(path))
    ? encodeURI(path).replace(/#/gu, "%23")
    : path;
}

// An uploaded item icon is a workspace-root path in the top-level frontmatter
// `icon` key, e.g. `icon: .assets/logo.png`, so it follows asset moves too.
function rewriteFrontmatterIcon(
  markdown: string,
  previousPath: string,
  nextPath: string,
  onRewrite: () => void
): string {
  const frontmatter = markdown.match(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/u)?.[0];
  if (!frontmatter) return markdown;

  const rewritten = frontmatter.replace(
    /^(icon:[ \t]*)(["']?)([^"'\r\n]+?)\2([ \t]*)$/mu,
    (match, opening: string, quote: string, value: string, trailing: string) => {
      const mapped = rewriteReferenceTarget(value, previousPath, nextPath, undefined, false);
      if (!mapped) return match;
      onRewrite();
      return `${opening}${quote}${mapped}${quote}${trailing}`;
    }
  );

  return rewritten === frontmatter ? markdown : rewritten + markdown.slice(frontmatter.length);
}

function rewriteDestinationBody(
  body: string,
  embed: boolean,
  mapTarget: ReferenceMapper
): { changed: boolean; value: string } {
  const leading = body.match(/^\s*/u)?.[0] ?? "";
  const trailing = body.match(/\s*$/u)?.[0] ?? "";
  let core = body.slice(leading.length, body.length - trailing.length);
  let title = "";
  const titleMatch = core.match(/^(.*?)(\s+(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\([^)]*\)))$/u);
  if (titleMatch) {
    core = titleMatch[1] ?? core;
    title = titleMatch[2] ?? "";
  }

  const wrapped = core.startsWith("<") && core.endsWith(">");
  const target = wrapped ? core.slice(1, -1) : core;
  // Angle brackets already allow spaces; bare destinations encode them.
  const mapped = mapTarget(target, { encodeWhitespace: !wrapped, embed });
  if (!mapped) return { changed: false, value: body };
  return {
    changed: true,
    value: `${leading}${wrapped ? `<${mapped}>` : mapped}${title}${trailing}`
  };
}

function rewriteReferenceTarget(
  target: string,
  previousPath: string,
  nextPath: string,
  sourcePath: string | undefined,
  encodeWhitespace: boolean
): string | null {
  if (
    !target ||
    target.startsWith("#") ||
    target.startsWith("/") ||
    (target.startsWith("../") && !sourcePath) ||
    /^[a-z][a-z\d+.-]*:/iu.test(target) ||
    target.startsWith("//")
  ) {
    return null;
  }

  const suffixIndex = firstSuffixIndex(target);
  const rawPath = suffixIndex === -1 ? target : target.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : target.slice(suffixIndex);
  const dotPrefix = rawPath.startsWith("./") ? "./" : "";
  const encodedPath = dotPrefix ? rawPath.slice(2) : rawPath;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(encodedPath);
  } catch {
    return null;
  }

  const normalized = normalizeReferencePath(decodedPath);
  let moved = normalized
    ? movedReferencePath(normalized, previousPath, nextPath)
    : null;
  if (!moved && sourcePath) {
    const sourceDirectory = directoryName(sourcePath);
    const absoluteTarget = normalizeReferencePath(joinReferencePath(sourceDirectory, decodedPath));
    const movedAbsolute = absoluteTarget
      ? movedReferencePath(absoluteTarget, previousPath, nextPath)
      : null;
    if (movedAbsolute) moved = relativeReferencePath(sourceDirectory, movedAbsolute);
  }
  if (!moved) return null;
  return `${dotPrefix}${encodedReferencePath(moved, encodedPath, encodeWhitespace)}${suffix}`;
}

function movedReferencePath(target: string, previousPath: string, nextPath: string): string | null {
  if (target === previousPath) return nextPath;

  const previousWithoutExtension = stripMarkdownExtension(previousPath);
  if (previousWithoutExtension !== previousPath && target === previousWithoutExtension) {
    return stripMarkdownExtension(nextPath);
  }

  if (!target.startsWith(`${previousPath}/`)) return null;
  const relative = target.slice(previousPath.length + 1);
  const previousName = baseName(previousPath);
  const nextName = baseName(nextPath);
  if (relative === `${previousName}.index.md`) {
    return joinReferencePath(nextPath, `${nextName}.index.md`);
  }
  if (relative === `${previousName}.db.md`) {
    return joinReferencePath(nextPath, `${nextName}.db.md`);
  }
  return joinReferencePath(nextPath, relative);
}

function rewriteOutsideCode(markdown: string, rewrite: (text: string) => string): string {
  const pieces = markdown.split(/(\r?\n)/u);
  let fence: { marker: "`" | "~"; length: number } | null = null;
  let output = "";

  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]!;
    if (index % 2 === 1) { output += piece; continue; }
    const markerMatch = piece.match(/^ {0,3}(`{3,}|~{3,})(.*)$/u);
    if (markerMatch) {
      const markerText = markerMatch[1]!;
      const marker = markerText[0] as "`" | "~";
      if (!fence && markerMatch[2]!.trim() === "columns") {
        let closing = index + 2;
        while (closing < pieces.length) {
          const end = pieces[closing]!.match(/^ {0,3}(`{3,}|~{3,})\s*$/u);
          if (end && end[1]![0] === marker && end[1]!.length >= markerText.length) break;
          closing += 2;
        }
        if (closing < pieces.length) {
          const source = pieces.slice(index + 2, closing).join("");
          if (splitColumnsSource(source)) {
            output += piece + (pieces[index + 1] ?? "") + rewriteOutsideCode(source, rewrite) + pieces[closing];
            index = closing;
            continue;
          }
        }
      }
      if (!fence) fence = { marker, length: markerText.length };
      else if (marker === fence.marker && markerText.length >= fence.length && !markerMatch[2]!.trim()) fence = null;
      output += piece;
      continue;
    }
    if (fence) { output += piece; continue; }

    let cursor = 0;
    for (const match of piece.matchAll(/(`+)(.*?)\1/gu)) {
      const start = match.index ?? 0;
      output += rewrite(piece.slice(cursor, start)) + match[0];
      cursor = start + match[0].length;
    }
    output += rewrite(piece.slice(cursor));
  }
  return output;
}

function firstSuffixIndex(target: string): number {
  const queryIndex = target.indexOf("?");
  const fragmentIndex = target.indexOf("#");
  if (queryIndex === -1) return fragmentIndex;
  if (fragmentIndex === -1) return queryIndex;
  return Math.min(queryIndex, fragmentIndex);
}

function stripMarkdownExtension(value: string): string {
  return value.toLocaleLowerCase().endsWith(".md") ? value.slice(0, -3) : value;
}

// Labels generated from the target's title follow a rename: plain links that
// show the title, and `@` mentions. Custom labels are the author's text.
function repairedLinkLabel(label: string, previousPath: string, nextPath: string): string {
  const previousTitle = displayTitle(previousPath);
  if (label === previousTitle) return displayTitle(nextPath);
  if (label === `@${previousTitle}`) return `@${displayTitle(nextPath)}`;
  return label;
}

function displayTitle(value: string): string {
  return stripMarkdownExtension(baseName(value));
}

function baseName(value: string): string {
  return value.split("/").at(-1) ?? value;
}

function joinReferencePath(parent: string, child: string): string {
  return parent ? `${parent}/${child}` : child;
}

function directoryName(value: string): string {
  const parts = value.split("/");
  parts.pop();
  return parts.join("/");
}

function relativeReferencePath(fromDirectory: string, target: string): string {
  const fromParts = fromDirectory ? fromDirectory.split("/") : [];
  const targetParts = target ? target.split("/") : [];
  let commonLength = 0;
  while (
    commonLength < fromParts.length &&
    commonLength < targetParts.length &&
    fromParts[commonLength] === targetParts[commonLength]
  ) {
    commonLength += 1;
  }
  return [
    ...fromParts.slice(commonLength).map(() => ".."),
    ...targetParts.slice(commonLength)
  ].join("/") || ".";
}

function normalizeReferencePath(input: string): string | null {
  const parts: string[] = [];
  for (const part of input.replace(/\\/gu, "/").trim().split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/");
}
