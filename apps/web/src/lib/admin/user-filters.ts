/**
 * The admin page's account filters: what the menus offer, and how they read
 * from and write to the URL. The values are the ones public.admin_list_users
 * takes; anything else falls back to the default.
 */

export type UserFilterOption = { value: string; label: string; triggerLabel?: string };

export const USER_FILTERS = {
  plan: [
    { value: "all", label: "Any plan", triggerLabel: "Plan" },
    { value: "basic", label: "Basic" },
    { value: "plus", label: "Plus" },
    { value: "pro", label: "Pro" },
  ],
  subscription: [
    { value: "all", label: "Any subscription", triggerLabel: "Subscription" },
    { value: "renews", label: "Renews" },
    { value: "ends", label: "Won't renew" },
    { value: "trial", label: "On a trial" },
    { value: "payment", label: "Payment problem" },
    { value: "lapsed", label: "Lapsed" },
  ],
  activity: [
    { value: "all", label: "Any activity", triggerLabel: "Activity" },
    { value: "day", label: "Active in the last day" },
    { value: "week", label: "Active in the last 7 days" },
    { value: "month", label: "Active in the last 30 days" },
    { value: "quiet", label: "Not active for 30 days" },
    { value: "never_studied", label: "Never studied" },
  ],
  joined: [
    { value: "all", label: "Joined any time", triggerLabel: "Joined" },
    { value: "7", label: "Joined in the last 7 days" },
    { value: "30", label: "Joined in the last 30 days" },
    { value: "90", label: "Joined in the last 90 days" },
    { value: "365", label: "Joined in the last year" },
  ],
  account: [
    { value: "all", label: "Everyone", triggerLabel: "Type" },
    { value: "publisher", label: "Published a deck" },
    { value: "university", label: "Verified university" },
    { value: "admin", label: "Admins" },
    { value: "deleting", label: "Being deleted" },
  ],
} as const satisfies Record<string, readonly UserFilterOption[]>;

export type UserFilterKey = keyof typeof USER_FILTERS;
export const USER_FILTER_KEYS = Object.keys(USER_FILTERS) as UserFilterKey[];

export const USER_SORTS = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "active", label: "Last active" },
  { value: "reviews", label: "Most reviews" },
] as const;

export type UserFilters = Record<UserFilterKey, string> & { sort: string };

export const DEFAULT_USER_FILTERS: UserFilters = {
  plan: "all",
  subscription: "all",
  activity: "all",
  joined: "all",
  account: "all",
  sort: "newest",
};

export const USERS_PAGE_SIZE = 50;

function known(options: readonly UserFilterOption[], value: string | null, fallback: string): string {
  return options.some((option) => option.value === value) ? value! : fallback;
}

export function readUserFilters(params: URLSearchParams): UserFilters {
  const filters = { ...DEFAULT_USER_FILTERS };
  for (const key of USER_FILTER_KEYS) filters[key] = known(USER_FILTERS[key], params.get(key), "all");
  filters.sort = known(USER_SORTS, params.get("sort"), DEFAULT_USER_FILTERS.sort);
  return filters;
}

export function hasUserFilters(filters: UserFilters): boolean {
  return USER_FILTER_KEYS.some((key) => filters[key] !== "all");
}

export function usersUrl(query: string, filters: UserFilters, offset: number): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  for (const key of USER_FILTER_KEYS) if (filters[key] !== "all") params.set(key, filters[key]);
  if (filters.sort !== DEFAULT_USER_FILTERS.sort) params.set("sort", filters.sort);
  if (offset > 0) params.set("offset", String(offset));
  const search = params.toString();
  return `/api/admin/users${search ? `?${search}` : ""}`;
}
