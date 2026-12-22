// Curated list of common dev/server ports.
// Kept hand-tuned so tier 1 stays under ~80 entries and completes in <500ms.
const TIER_1 = [
  80, 443,
  // Node / React / generic dev servers
  3000, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010,
  3333,
  // Misc dev
  4000, 4001, 4002, 4003, 4004, 4005, 4200, 4321, 4567,
  // Flask / generic
  5000, 5001, 5002, 5003, 5004, 5005,
  // Vite
  5173, 5174, 5175, 5176, 5177, 5178, 5179, 5180,
  // Live server / Kibana / Storybook
  5500, 5501, 5601, 6006,
  // Misc
  7000, 7001, 7070, 7777,
  // Python / Django / generic
  8000, 8001, 8002, 8003, 8004, 8005, 8006, 8007, 8008, 8009, 8010,
  8025, // Mailhog
  // Tomcat / generic 8080 family
  8080, 8081, 8082, 8083, 8084, 8085, 8086, 8087, 8088, 8089, 8090,
  8443, 8888, 8889,
  // Common app servers / metrics
  9000, 9090, 9091, 9200, 9229,
  // Local LLM / DB UIs / queues / admin
  11434, 15672, 27017, 5432, 5984, 6379, 9092
];

const TIER_1_SET = new Set(TIER_1);

function range(from, to, exclude) {
  const out = [];
  for (let p = from; p <= to; p++) if (!exclude.has(p)) out.push(p);
  return out;
}

// Tier 2 = 3000-9999 minus tier 1
const TIER_2 = range(3000, 9999, TIER_1_SET);
const TIER_2_SET = new Set(TIER_2);

const TIER_1_OR_2 = new Set([...TIER_1, ...TIER_2]);

export const ports = {
  tier1: () => [...TIER_1],
  tier2: () => [...TIER_2],
  // Tier 3 = 1024-65535 minus tier 1 and tier 2
  tier3: () => range(1024, 65535, TIER_1_OR_2)
};
