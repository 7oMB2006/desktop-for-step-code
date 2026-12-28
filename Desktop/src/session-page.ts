export const initialRows = 5;
export const pageSize = 10;

export function sessionPage<T extends { id: string }>(all: T[], limit: number, searching: boolean, pinned: (item: T) => boolean) {
  let hidden = 0, nextLimit = limit, canCollapse = false;
  let firstHidden: string | undefined;
  const items = searching ? all : all.filter((item, index) => {
    if (index < initialRows || pinned(item)) return true;
    if (index < limit) {
      canCollapse = true;
      return true;
    }
    // Already visible exceptions must not consume slots in the next batch.
    firstHidden ??= item.id;
    if (++hidden <= pageSize) nextLimit = index + 1;
    return false;
  });
  return { items, hidden, firstHidden, nextLimit, canCollapse };
}
