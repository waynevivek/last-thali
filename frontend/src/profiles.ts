import type { DemoProfile, Role } from "./types";

export const DEMO_PROFILES: DemoProfile[] = [
  {
    id: "caterer-sharma",
    role: "caterer",
    name: "Sharma Tent & Catering",
    subtitle: "Royal Orchid Lawn, Rohini",
    address: "Royal Orchid Lawn, Gate 2, Rohini, Delhi",
    lat: 28.7041,
    lng: 77.1025,
  },
  {
    id: "shelter-asha",
    role: "shelter",
    name: "Asha Night Shelter",
    subtitle: "2.0 km away · Sector 7",
    address: "Sector 7 Community Hall, Rohini, Delhi",
    lat: 28.722,
    lng: 77.1025,
  },
  {
    id: "shelter-roti",
    role: "shelter",
    name: "Roti Bank Delhi",
    subtitle: "3.4 km away · Pitampura",
    address: "Metro Gate 3, Pitampura, Delhi",
    lat: 28.6989,
    lng: 77.1369,
  },
  {
    id: "shelter-basera",
    role: "shelter",
    name: "Rain Basera #4",
    subtitle: "4.6 km away · Shalimar Bagh",
    address: "Ring Road Service Lane, Shalimar Bagh, Delhi",
    lat: 28.7176,
    lng: 77.1476,
  },
  {
    id: "volunteer-priya",
    role: "volunteer",
    name: "Priya",
    subtitle: "Scooter · 1.2 km from lawn",
    address: "Sector 8 Market, Rohini, Delhi",
    lat: 28.709,
    lng: 77.113,
  },
  {
    id: "volunteer-arjun",
    role: "volunteer",
    name: "Arjun",
    subtitle: "Car · 2.5 km from lawn",
    address: "Madhuban Chowk, Rohini, Delhi",
    lat: 28.685,
    lng: 77.115,
  },
];

export function profilesForRole(role: Role): DemoProfile[] {
  return DEMO_PROFILES.filter((p) => p.role === role);
}

export function findProfile(id: string | null): DemoProfile {
  return DEMO_PROFILES.find((p) => p.id === id) ?? DEMO_PROFILES[0];
}
