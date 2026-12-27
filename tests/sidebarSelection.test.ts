// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createEmptySidebarSelection,
  reconcileSidebarSelection,
  selectSidebarItem,
  selectSidebarItemFromContextMenu,
} from "@/features/sidebarSelection";

const ORDER = ["a", "b", "c", "d"];

describe("sidebar selection", () => {
  it("plain click selects only the clicked item", () => {
    const next = selectSidebarItem(
      createEmptySidebarSelection(),
      ORDER,
      "b",
      { shiftKey: false, metaKey: false },
    );

    expect(next).toEqual({
      selectedIds: ["b"],
      anchorId: "b",
    });
  });

  it("meta click toggles items without changing the display order", () => {
    const selected = selectSidebarItem(
      { selectedIds: ["b"], anchorId: "b" },
      ORDER,
      "d",
      { shiftKey: false, metaKey: true },
    );
    const toggledOff = selectSidebarItem(
      selected,
      ORDER,
      "b",
      { shiftKey: false, metaKey: true },
    );

    expect(selected.selectedIds).toEqual(["b", "d"]);
    expect(toggledOff).toEqual({
      selectedIds: ["d"],
      anchorId: "b",
    });
  });

  it("shift click replaces the selection with the anchor range", () => {
    const next = selectSidebarItem(
      { selectedIds: ["b"], anchorId: "b" },
      ORDER,
      "d",
      { shiftKey: true, metaKey: false },
    );

    expect(next).toEqual({
      selectedIds: ["b", "c", "d"],
      anchorId: "b",
    });
  });

  it("meta+shift click unions the range into the current selection", () => {
    const next = selectSidebarItem(
      { selectedIds: ["a"], anchorId: "b" },
      ORDER,
      "d",
      { shiftKey: true, metaKey: true },
    );

    expect(next).toEqual({
      selectedIds: ["a", "b", "c", "d"],
      anchorId: "b",
    });
  });

  it("ctrl click toggles items on Windows/Linux without changing the display order", () => {
    const selected = selectSidebarItem(
      { selectedIds: ["b"], anchorId: "b" },
      ORDER,
      "d",
      { shiftKey: false, metaKey: false, ctrlKey: true },
    );
    const toggledOff = selectSidebarItem(
      selected,
      ORDER,
      "b",
      { shiftKey: false, metaKey: false, ctrlKey: true },
    );

    expect(selected.selectedIds).toEqual(["b", "d"]);
    expect(toggledOff).toEqual({
      selectedIds: ["d"],
      anchorId: "b",
    });
  });

  it("ctrl+shift click unions the range into the current selection on Windows/Linux", () => {
    const next = selectSidebarItem(
      { selectedIds: ["a"], anchorId: "b" },
      ORDER,
      "d",
      { shiftKey: true, metaKey: false, ctrlKey: true },
    );

    expect(next).toEqual({
      selectedIds: ["a", "b", "c", "d"],
      anchorId: "b",
    });
  });

  it("context menu keeps an existing multi-selection", () => {
    const next = selectSidebarItemFromContextMenu(
      { selectedIds: ["b", "c"], anchorId: "b" },
      ORDER,
      "c",
    );

    expect(next).toEqual({
      selectedIds: ["b", "c"],
      anchorId: "b",
    });
  });

  it("context menu collapses to the clicked item when it was not selected", () => {
    const next = selectSidebarItemFromContextMenu(
      { selectedIds: ["b", "c"], anchorId: "b" },
      ORDER,
      "d",
    );

    expect(next).toEqual({
      selectedIds: ["d"],
      anchorId: "d",
    });
  });

  it("reconcile drops removed hashes and invalid anchors", () => {
    const next = reconcileSidebarSelection(
      { selectedIds: ["b", "x", "d"], anchorId: "x" },
      ["a", "b", "c"],
    );

    expect(next).toEqual({
      selectedIds: ["b"],
      anchorId: null,
    });
  });
});
