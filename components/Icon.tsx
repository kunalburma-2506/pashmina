// The app's line icons, all drawn on the same 24 x 24 grid.
const PATHS = {
  home: "M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  meals: "M7 3v7a2.5 2.5 0 0 1-5 0V3M4.5 3v18M20 21v-7h-3.5c0-6 1.2-9.500 3.500-11z",
  wallet: "M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11M16.500 13.500h.01",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500c.8-4 3.700-6 7.500-6s6.700 2 7.500 6",
  people: "M9 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c.6-3.700 3-5.500 6.500-5.500s5.900 1.800 6.500 5.500M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.900c2 .7 3.100 2.400 3.500 5.100",
  scan: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z",
  breakfast: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400",
  lunch: "M3 12h18a9 9 0 0 1-5 8H8a9 9 0 0 1-5-8zM8 8c-1-1.500 1-2.500 0-4M12 8c-1-1.500 1-2.500 0-4M16 8c-1-1.500 1-2.500 0-4",
  snacks: "M5 9h12v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM17 10.500h1.500a2.500 2.500 0 0 1 0 5H17M9 6V4M13 6V4",
  dinner: "M20 14.500A8.500 8.500 0 1 1 9.500 4a7 7 0 0 0 10.500 10.500z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5.200l3.300 2",
  history: "M4 5v4.500h4.500M4.300 9.500A8.500 8.500 0 1 1 3.500 13M12 8v4.500l3 1.800",
  week: "M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01",
  back: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  down: "M5 9l7 7 7-7",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12.500l4.700 4.700L19 7.500",
  plus: "M12 5v14M5 12h14",
  edit: "M4 20l1-4.500L16 4.500a2 2 0 0 1 3 3L8.500 18.500zM14 6.500l3 3",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20.500 20.500 16 16",
  key: "M15 14a5 5 0 1 0-4.700-3.300L4 17v3h3l1-1v-2h2v-2l1.700-1.700A5 5 0 0 0 15 14zM16.500 7.500h.01",
  logout: "M14 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h9",
  swap: "M4 8h14l-3.500-3.500M20 16H6l3.500 3.500",
} as const;

export type IconName = keyof typeof PATHS;

export default function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.800" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The icon of a meal type; anything unknown gets the plate. */
export function mealIcon(type: string): IconName {
  return type === "breakfast" || type === "snacks" || type === "dinner" ? type : "lunch";
}
