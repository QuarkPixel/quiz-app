export type SidebarSelectionState = {
  selectedIds: string[];
  anchorId: string | null;
};

export type SidebarSelectionModifiers = {
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey?: boolean;
};

export function createEmptySidebarSelection(): SidebarSelectionState {
  return { selectedIds: [], anchorId: null };
}

function filterKnownIds(
  ids: Iterable<string>,
  orderedIds: readonly string[],
): string[] {
  const allowed = new Set(orderedIds);
  const picked = new Set<string>();

  for (const id of ids) {
    if (!allowed.has(id) || picked.has(id)) continue;
    picked.add(id);
  }

  return orderedIds.filter((id) => picked.has(id));
}

function findRange(
  orderedIds: readonly string[],
  startId: string,
  endId: string,
): string[] {
  const startIndex = orderedIds.indexOf(startId);
  const endIndex = orderedIds.indexOf(endId);
  if (startIndex === -1 || endIndex === -1) return [endId];

  const from = Math.min(startIndex, endIndex);
  const to = Math.max(startIndex, endIndex);
  return orderedIds.slice(from, to + 1);
}

export function reconcileSidebarSelection(
  selection: SidebarSelectionState,
  orderedIds: readonly string[],
): SidebarSelectionState {
  const selectedIds = filterKnownIds(selection.selectedIds, orderedIds);
  const anchorId =
    selection.anchorId !== null && orderedIds.includes(selection.anchorId)
      ? selection.anchorId
      : null;

  return { selectedIds, anchorId };
}

export function selectSidebarItem(
  selection: SidebarSelectionState,
  orderedIds: readonly string[],
  bankId: string,
  modifiers: SidebarSelectionModifiers,
): SidebarSelectionState {
  if (!orderedIds.includes(bankId)) return selection;

  const multiKey = modifiers.metaKey || Boolean(modifiers.ctrlKey);

  if (modifiers.shiftKey) {
    const anchorId = selection.anchorId ?? bankId;
    const range = findRange(orderedIds, anchorId, bankId);
    const selectedIds = multiKey
      ? filterKnownIds([...selection.selectedIds, ...range], orderedIds)
      : range;

    return { selectedIds, anchorId };
  }

  if (multiKey) {
    const hasId = selection.selectedIds.includes(bankId);
    const selectedIds = hasId
      ? selection.selectedIds.filter((selectedId) => selectedId !== bankId)
      : filterKnownIds([...selection.selectedIds, bankId], orderedIds);

    return { selectedIds, anchorId: bankId };
  }

  return { selectedIds: [bankId], anchorId: bankId };
}

export function selectSidebarItemFromContextMenu(
  selection: SidebarSelectionState,
  orderedIds: readonly string[],
  bankId: string,
): SidebarSelectionState {
  if (!orderedIds.includes(bankId)) return selection;
  if (selection.selectedIds.includes(bankId)) return selection;
  return { selectedIds: [bankId], anchorId: bankId };
}
