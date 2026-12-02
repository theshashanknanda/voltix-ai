export type FileCommentLike = {
  startLine: number;
  endLine: number;
  createdAt: string;
  resolvedAt: string | null;
  filePath: string;
};

/** Inclusive 1-based range must fit the file's current line count. */
export function isValidLineRange(startLine: number, endLine: number, fileLineCount: number): boolean {
  return Number.isInteger(startLine)
    && Number.isInteger(endLine)
    && fileLineCount >= 1
    && startLine >= 1
    && startLine <= endLine
    && endLine <= fileLineCount;
}

export function lineCount(content: string): number {
  return content.length === 0 ? 0 : content.split('\n').length;
}

export function commentsForFile<T extends { filePath: string }>(comments: T[], filePath: string): T[] {
  return comments.filter(comment => comment.filePath === filePath);
}

/** Open first (by start line, then createdAt), then resolved the same way. */
export function sortComments<T extends { startLine: number; createdAt: string; resolvedAt: string | null }>(
  comments: T[],
): T[] {
  return [...comments].sort((a, b) => {
    const aResolved = a.resolvedAt ? 1 : 0;
    const bResolved = b.resolvedAt ? 1 : 0;
    if (aResolved !== bResolved) return aResolved - bResolved;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function filterComments<T extends { resolvedAt: string | null }>(
  comments: T[],
  showResolved: boolean,
): T[] {
  return showResolved ? comments : comments.filter(comment => !comment.resolvedAt);
}
