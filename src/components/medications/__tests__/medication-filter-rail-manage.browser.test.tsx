import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { MedicationFilterRail } from "../medication-filter-rail";

/**
 * "Manage categories" is the Category menu's last item, behind a divider:
 * choosing it opens the manager and leaves the filter as it was.
 */
describe("<MedicationFilterRail> manage categories", () => {
  it("sits last in the Category menu, behind a divider, and filters nothing", async () => {
    const onCategoryChange = vi.fn();
    const onOpenManageCategories = vi.fn();
    await renderWithApp(
      <MedicationFilterRail
        searchText=""
        onSearchChange={vi.fn()}
        searchInputRef={{ current: null }}
        category="ALL"
        onCategoryChange={onCategoryChange}
        categoryOptions={[{ value: "PAIN", label: "Pain" }]}
        canManageCategories
        onOpenManageCategories={onOpenManageCategories}
        fromDay=""
        toDay=""
        onFromDayChange={vi.fn()}
        onToDayChange={vi.fn()}
        onResetFilters={vi.fn()}
        isFiltered={false}
        total={3}
      />,
    );
    // No standalone button beside the pill.
    expect(
      document.querySelector(
        'button[data-slot="medication-categories-manage"]',
      ),
    ).toBeNull();

    await userEvent.click(page.getByRole("combobox", { name: "Category" }));
    const options = page.getByRole("option").elements();
    const last = options[options.length - 1];
    expect(last.getAttribute("data-slot")).toBe("medication-categories-manage");
    expect(last.textContent).toContain("Manage categories…");
    expect(last.previousElementSibling?.getAttribute("data-slot")).toBe(
      "select-separator",
    );

    await userEvent.click(last);
    expect(onOpenManageCategories).toHaveBeenCalledTimes(1);
    expect(onCategoryChange).not.toHaveBeenCalled();
  });
});
