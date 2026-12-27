/** Delivery areas we can place on the map. The first area in each city is the default. */
export const AREAS = {
  Bengaluru: { "MG Road": [12.9756, 77.6068], Koramangala: [12.9352, 77.6245], Indiranagar: [12.9719, 77.6412], Jayanagar: [12.925, 77.5938], Malleshwaram: [13.0031, 77.5643] },
  Mumbai: { Kurla: [19.0726, 72.8845], Dadar: [19.0178, 72.8478], Bandra: [19.0596, 72.8295], Andheri: [19.1136, 72.8697], Powai: [19.1176, 72.906] },
  Delhi: { "Connaught Place": [28.6315, 77.2167], "Karol Bagh": [28.6519, 77.1909], "Lajpat Nagar": [28.5677, 77.2433], "Hauz Khas": [28.5494, 77.2001], "Civil Lines": [28.6814, 77.2227] },
  Hyderabad: { Abids: [17.393, 78.473], "Banjara Hills": [17.4156, 78.4347], Secunderabad: [17.4399, 78.4983], Charminar: [17.3616, 78.4747], Begumpet: [17.4447, 78.4664] },
  Chennai: { Egmore: [13.0732, 80.2609], "T Nagar": [13.0418, 80.2341], Mylapore: [13.0368, 80.2676], "Anna Nagar": [13.085, 80.2101], Adyar: [13.0067, 80.257] },
  Pune: { Shivajinagar: [18.5308, 73.8475], "Koregaon Park": [18.5362, 73.894], Kothrud: [18.5074, 73.8077], Hadapsar: [18.5089, 73.926], Swargate: [18.5018, 73.8636] },
} satisfies Record<string, Record<string, [number, number]>>;

export type City = keyof typeof AREAS;
export const CITIES = Object.keys(AREAS) as City[];

const ALIASES: Record<string, City> = { bangalore: "Bengaluru", blr: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", hyd: "Hyderabad", poona: "Pune" };

export function findCity(input: string): City | null {
  const wanted = input.trim().toLowerCase();
  return CITIES.find((c) => c.toLowerCase() === wanted) ?? ALIASES[wanted] ?? null;
}

export function findArea(city: City, area?: string | null) {
  const areas = AREAS[city] as Record<string, [number, number]>;
  const name = Object.keys(areas).find((a) => a.toLowerCase() === area?.trim().toLowerCase()) ?? Object.keys(areas)[0]!;
  const [lat, lng] = areas[name]!;
  return { name, lat, lng };
}

const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const RIDER_KMPH = 25;

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Delivery ETA = prep time + this. */
export function travelMinutes(from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  return Math.max(3, Math.ceil(((distanceKm(from, to) * ROAD_FACTOR) / RIDER_KMPH) * 60));
}
