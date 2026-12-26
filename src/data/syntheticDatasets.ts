import { tableFromArrays, tableToIPC, type Table } from 'apache-arrow';
import type { DatasetId, QueryTemplate, SyntheticDatasetSpec } from '../types/workbench';

export const SYNTHETIC_ROW_COUNT = 100_000;

export const SYNTHETIC_DATASETS: SyntheticDatasetSpec[] = [
  {
    id: 'ecommerce_orders',
    tableName: 'ecommerce_orders',
    title: 'E-Commerce Revenue & Churn',
    shortTitle: 'E-Commerce (100k)',
    subtitle: '100,000 orders across 4 global regions, 6 product lines & 5 customer cohorts',
    rowCount: SYNTHETIC_ROW_COUNT,
    accentColor: '#14b8a6',
    defaultTemplateId: 'ecom-monthly-growth',
  },
  {
    id: 'bay_area_trips',
    tableName: 'bay_area_trips',
    title: 'Bay Area Transit & Ride Demand',
    shortTitle: 'Bay Area Transit (100k)',
    subtitle: '100,000 multimodal trips across SF, Oakland, Berkeley, San Jose & SFO corridors',
    rowCount: SYNTHETIC_ROW_COUNT,
    accentColor: '#6366f1',
    defaultTemplateId: 'transit-hourly-commute',
  },
  {
    id: 'saas_telemetry',
    tableName: 'saas_telemetry',
    title: 'SaaS Usage Telemetry',
    shortTitle: 'SaaS Telemetry (100k)',
    subtitle: '100,000 edge API & analytics telemetry events across 5 global PoPs & 4 tiers',
    rowCount: SYNTHETIC_ROW_COUNT,
    accentColor: '#f59e0b',
    defaultTemplateId: 'saas-latency-percentiles',
  },
];

/**
 * Deterministic Mulberry32 PRNG — guarantees identical 100,000-row synthetic datasets
 * across every load, test run, and browser session with zero network calls.
 */
export function createDeterministicPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GeneratedArrowDataset {
  spec: SyntheticDatasetSpec;
  arrowTable: Table;
  ipcStream: Uint8Array;
  generationMs: number;
}

const ECOM_MONTHS = [
  '2025-01',
  '2025-02',
  '2025-03',
  '2025-04',
  '2025-05',
  '2025-06',
  '2025-07',
  '2025-08',
  '2025-09',
  '2025-10',
  '2025-11',
  '2025-12',
];
const ECOM_SEASON_WEIGHTS = [0.74, 0.78, 0.86, 0.91, 0.96, 1.01, 0.98, 1.04, 1.12, 1.21, 1.44, 1.56];
const ECOM_COHORTS = ['2024-Q3', '2024-Q4', '2025-Q1', '2025-Q2', '2025-Q3'];
const ECOM_REGIONS = ['North America', 'EMEA', 'APAC', 'LATAM'];
const ECOM_CATEGORIES = [
  'Compute Hardware',
  'Audio Studio',
  'Smart Home',
  'Developer Gear',
  'Cloud Credits',
  'Ergonomics',
];
const ECOM_CAT_BASE_PRICE = [420, 265, 148, 195, 310, 235];
const ECOM_CHANNELS = ['Organic Search', 'Product-Led', 'Partner Referral', 'Paid Social', 'Direct'];
const ECOM_TIERS = ['Enterprise', 'Growth', 'Starter'];
const ECOM_TIER_MULT = [2.35, 1.35, 0.78];

export function generateEcommerceOrdersArrow(rowCount = SYNTHETIC_ROW_COUNT): Table {
  const rand = createDeterministicPrng(0x5146_ec01);

  const orderId = new Int32Array(rowCount);
  const orderMonth = new Array<string>(rowCount);
  const signupCohort = new Array<string>(rowCount);
  const region = new Array<string>(rowCount);
  const category = new Array<string>(rowCount);
  const channel = new Array<string>(rowCount);
  const customerTier = new Array<string>(rowCount);
  const units = new Int32Array(rowCount);
  const grossRevenue = new Float64Array(rowCount);
  const discountPct = new Float64Array(rowCount);
  const netRevenue = new Float64Array(rowCount);
  const churnRiskScore = new Float64Array(rowCount);
  const churned90d = new Array<boolean>(rowCount);

  for (let i = 0; i < rowCount; i++) {
    orderId[i] = 100_001 + i;

    // Weighted month distribution favoring Q4 growth
    const rMonth = rand();
    const mIdx = Math.min(11, Math.floor(Math.pow(rMonth, 0.86) * 12));
    orderMonth[i] = ECOM_MONTHS[mIdx];

    const cIdx = Math.min(ECOM_COHORTS.length - 1, Math.floor(rand() * ECOM_COHORTS.length));
    signupCohort[i] = ECOM_COHORTS[cIdx];

    const rRegion = rand();
    const regIdx = rRegion < 0.42 ? 0 : rRegion < 0.70 ? 1 : rRegion < 0.88 ? 2 : 3;
    region[i] = ECOM_REGIONS[regIdx];

    const catIdx = Math.floor(rand() * ECOM_CATEGORIES.length);
    category[i] = ECOM_CATEGORIES[catIdx];

    const chIdx = Math.floor(rand() * ECOM_CHANNELS.length);
    channel[i] = ECOM_CHANNELS[chIdx];

    const rTier = rand();
    const tierIdx = rTier < 0.22 ? 0 : rTier < 0.62 ? 1 : 2;
    customerTier[i] = ECOM_TIERS[tierIdx];

    const u = 1 + Math.floor(Math.pow(rand(), 1.7) * 9);
    units[i] = u;

    const unitPrice =
      ECOM_CAT_BASE_PRICE[catIdx] *
      ECOM_TIER_MULT[tierIdx] *
      ECOM_SEASON_WEIGHTS[mIdx] *
      (0.75 + rand() * 0.55);
    const gross = Math.round(unitPrice * (0.65 + u * 0.38) * 100) / 100;
    grossRevenue[i] = gross;

    const disc = Math.round(Math.pow(rand(), 1.8) * 26 * 10) / 10;
    discountPct[i] = disc;
    netRevenue[i] = Math.round(gross * (1 - disc / 100) * 100) / 100;

    // Realistic churn probability driven by tier, cohort maturity & heavy discounting
    const baseChurn =
      (tierIdx === 2 ? 0.31 : tierIdx === 1 ? 0.17 : 0.08) +
      cIdx * 0.035 +
      (disc > 18 ? 0.11 : 0) +
      (regIdx === 3 ? 0.04 : 0);
    const risk = Math.min(0.97, Math.max(0.02, Math.round((baseChurn + (rand() - 0.5) * 0.18) * 1000) / 1000));
    churnRiskScore[i] = risk;
    churned90d[i] = rand() < baseChurn;
  }

  return tableFromArrays({
    order_id: orderId,
    order_month: orderMonth,
    signup_cohort: signupCohort,
    region,
    category,
    acquisition_channel: channel,
    customer_tier: customerTier,
    units,
    gross_revenue: grossRevenue,
    discount_pct: discountPct,
    net_revenue: netRevenue,
    churn_risk_score: churnRiskScore,
    churned_90d: churned90d,
  });
}

const TRANSIT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TRANSIT_ZONES = [
  'SF Financial Dist',
  'SoMa / Mission Bay',
  'Oakland Downtown',
  'Berkeley Campus',
  'San Jose Diridon',
  'Palo Alto',
  'SFO Airport',
  'Mission District',
];
const TRANSIT_MODES = [
  'BART Rapid',
  'EV Ridehail',
  'Caltrain Express',
  'Autonomous Shuttle',
  'Bay Ferry',
];
const TRANSIT_DATES: string[] = (() => {
  const list: string[] = [];
  for (let m = 9; m <= 11; m++) {
    const maxDay = m === 10 ? 31 : 30;
    const mm = String(m).padStart(2, '0');
    for (let d = 1; d <= maxDay; d++) {
      list.push(`2025-${mm}-${String(d).padStart(2, '0')}`);
    }
  }
  return list;
})();

export function generateBayAreaTripsArrow(rowCount = SYNTHETIC_ROW_COUNT): Table {
  const rand = createDeterministicPrng(0x5146_ba72);

  const tripId = new Int32Array(rowCount);
  const serviceDate = new Array<string>(rowCount);
  const dayOfWeek = new Array<string>(rowCount);
  const departureHour = new Int32Array(rowCount);
  const originZone = new Array<string>(rowCount);
  const destinationZone = new Array<string>(rowCount);
  const transitMode = new Array<string>(rowCount);
  const distanceKm = new Float64Array(rowCount);
  const durationMin = new Float64Array(rowCount);
  const surgeMultiplier = new Float64Array(rowCount);
  const fareUsd = new Float64Array(rowCount);
  const onTime = new Array<boolean>(rowCount);

  for (let i = 0; i < rowCount; i++) {
    tripId[i] = 500_001 + i;

    const dateIdx = Math.floor(rand() * TRANSIT_DATES.length);
    serviceDate[i] = TRANSIT_DATES[dateIdx];
    const dowIdx = dateIdx % 7;
    dayOfWeek[i] = TRANSIT_DAYS[dowIdx];
    const isWeekend = dowIdx >= 5;

    // Bimodal commute hour distribution on weekdays, midday/evening peak on weekends
    const bucket = rand();
    let hour: number;
    if (!isWeekend && bucket < 0.34) {
      hour = 7 + Math.floor(rand() * 3); // 7..9 AM rush
    } else if (!isWeekend && bucket < 0.72) {
      hour = 16 + Math.floor(rand() * 4); // 4..7 PM rush
    } else if (bucket < 0.90) {
      hour = 10 + Math.floor(rand() * 6); // midday
    } else {
      hour = (20 + Math.floor(rand() * 11)) % 24;
    }
    departureHour[i] = hour;

    const origIdx = Math.floor(rand() * TRANSIT_ZONES.length);
    let destIdx = Math.floor(rand() * (TRANSIT_ZONES.length - 1));
    if (destIdx >= origIdx) destIdx++;
    originZone[i] = TRANSIT_ZONES[origIdx];
    destinationZone[i] = TRANSIT_ZONES[destIdx];

    const rMode = rand();
    const modeIdx = rMode < 0.33 ? 0 : rMode < 0.60 ? 1 : rMode < 0.77 ? 2 : rMode < 0.91 ? 3 : 4;
    transitMode[i] = TRANSIT_MODES[modeIdx];

    const corridorSpread = Math.abs(origIdx - destIdx);
    const dist = Math.round((3.2 + corridorSpread * 6.4 + rand() * 11.5) * 100) / 100;
    distanceKm[i] = dist;

    const isRush = !isWeekend && ((hour >= 7 && hour <= 9) || (hour >= 16 && hour <= 18));
    const speedFactor = modeIdx === 0 || modeIdx === 2 ? 0.95 : isRush ? 1.85 : 1.32;
    const dur = Math.round((6 + dist * speedFactor * (0.82 + rand() * 0.38)) * 10) / 10;
    durationMin[i] = dur;

    const surge =
      modeIdx === 1 || modeIdx === 3
        ? Math.round((1 + (isRush ? 0.55 : 0.08) + (origIdx === 6 || destIdx === 6 ? 0.25 : 0) + rand() * 0.45) * 100) /
          100
        : 1.0;
    surgeMultiplier[i] = surge;

    const baseRate = modeIdx === 1 ? 1.72 : modeIdx === 3 ? 1.48 : 0.52;
    const baseFee = modeIdx === 1 ? 4.8 : modeIdx === 3 ? 4.2 : 2.95;
    fareUsd[i] = Math.round((baseFee + dist * baseRate) * surge * 100) / 100;

    const reliability = modeIdx === 0 || modeIdx === 2 ? 0.93 : isRush ? 0.81 : 0.90;
    onTime[i] = rand() < reliability;
  }

  return tableFromArrays({
    trip_id: tripId,
    service_date: serviceDate,
    day_of_week: dayOfWeek,
    departure_hour: departureHour,
    origin_zone: originZone,
    destination_zone: destinationZone,
    transit_mode: transitMode,
    distance_km: distanceKm,
    duration_min: durationMin,
    surge_multiplier: surgeMultiplier,
    fare_usd: fareUsd,
    on_time: onTime,
  });
}

const SAAS_TIERS = ['Enterprise', 'Scale', 'Team', 'Free'];
const SAAS_POPS = ['us-west-sjc', 'us-east-iad', 'eu-central-fra', 'ap-northeast-hnd', 'eu-west-lhr'];
const SAAS_MODULES = [
  'SQL Workbench',
  'Vector Index',
  'Parquet Sync',
  'Realtime Alerts',
  'Dashboard Embed',
  'SSO Audit',
];
const SAAS_SDKS = ['Web App', 'TypeScript SDK', 'Python SDK', 'REST CLI'];
const SAAS_DAYS: string[] = (() => {
  const days: string[] = [];
  for (let m = 10; m <= 12; m++) {
    const maxD = m === 10 ? 31 : m === 11 ? 30 : 20;
    const mm = String(m).padStart(2, '0');
    for (let d = 1; d <= maxD; d++) {
      days.push(`2025-${mm}-${String(d).padStart(2, '0')}`);
    }
  }
  return days;
})();

export function generateSaasTelemetryArrow(rowCount = SYNTHETIC_ROW_COUNT): Table {
  const rand = createDeterministicPrng(0x5146_5aa5);

  const eventId = new Int32Array(rowCount);
  const eventDay = new Array<string>(rowCount);
  const planTier = new Array<string>(rowCount);
  const regionPop = new Array<string>(rowCount);
  const featureModule = new Array<string>(rowCount);
  const sdkClient = new Array<string>(rowCount);
  const queryRowsScanned = new Int32Array(rowCount);
  const latencyMs = new Float64Array(rowCount);
  const cpuCredits = new Float64Array(rowCount);
  const cacheHit = new Array<boolean>(rowCount);
  const httpStatus = new Int32Array(rowCount);

  for (let i = 0; i < rowCount; i++) {
    eventId[i] = 900_001 + i;

    // Slight upward daily adoption trend across Q4
    const dayIdx = Math.min(SAAS_DAYS.length - 1, Math.floor(Math.pow(rand(), 0.88) * SAAS_DAYS.length));
    eventDay[i] = SAAS_DAYS[dayIdx];

    const rTier = rand();
    const tierIdx = rTier < 0.28 ? 0 : rTier < 0.58 ? 1 : rTier < 0.83 ? 2 : 3;
    planTier[i] = SAAS_TIERS[tierIdx];

    const rPop = rand();
    const popIdx = rPop < 0.32 ? 0 : rPop < 0.60 ? 1 : rPop < 0.77 ? 2 : rPop < 0.90 ? 3 : 4;
    regionPop[i] = SAAS_POPS[popIdx];

    const modIdx = Math.floor(rand() * SAAS_MODULES.length);
    featureModule[i] = SAAS_MODULES[modIdx];

    const sdkIdx = Math.floor(rand() * SAAS_SDKS.length);
    sdkClient[i] = SAAS_SDKS[sdkIdx];

    const scanned = Math.round(800 + Math.pow(rand(), 2.4) * (tierIdx === 0 ? 1_800_000 : 650_000));
    queryRowsScanned[i] = scanned;

    const hit = rand() < (modIdx === 4 ? 0.78 : 0.54);
    cacheHit[i] = hit;

    const popBase = popIdx <= 1 ? 18 : popIdx === 4 ? 26 : 34;
    const modWeight = modIdx === 1 ? 2.1 : modIdx === 2 ? 1.85 : modIdx === 0 ? 1.35 : 0.85;
    const tailSpike = rand() > 0.96 ? 140 + rand() * 290 : 0;
    const lat =
      Math.round(
        ((popBase * modWeight + (scanned / 35_000) * 3.8) * (hit ? 0.42 : 1.0) * (0.75 + rand() * 0.65) +
          tailSpike) *
          100,
      ) / 100;
    latencyMs[i] = lat;

    cpuCredits[i] = Math.round(((scanned / 100_000) * 0.85 + lat * 0.0045) * 1000) / 1000;

    const rErr = rand();
    httpStatus[i] = rErr < 0.968 ? 200 : rErr < 0.991 ? 429 : 503;
  }

  return tableFromArrays({
    event_id: eventId,
    event_day: eventDay,
    plan_tier: planTier,
    region_pop: regionPop,
    feature_module: featureModule,
    sdk_client: sdkClient,
    query_rows_scanned: queryRowsScanned,
    latency_ms: latencyMs,
    cpu_credits: cpuCredits,
    cache_hit: cacheHit,
    http_status: httpStatus,
  });
}

export function buildSyntheticArrowDataset(
  id: DatasetId,
  rowCount = SYNTHETIC_ROW_COUNT,
): GeneratedArrowDataset {
  const spec = SYNTHETIC_DATASETS.find((d) => d.id === id);
  if (!spec) {
    throw new Error(`Unknown synthetic dataset: ${id}`);
  }
  const t0 = performance.now();
  const arrowTable =
    id === 'ecommerce_orders'
      ? generateEcommerceOrdersArrow(rowCount)
      : id === 'bay_area_trips'
        ? generateBayAreaTripsArrow(rowCount)
        : generateSaasTelemetryArrow(rowCount);
  const ipcStream = tableToIPC(arrowTable, 'stream');
  const generationMs = Number((performance.now() - t0).toFixed(2));

  return {
    spec: { ...spec, rowCount },
    arrowTable,
    ipcStream,
    generationMs,
  };
}

export const QUERY_TEMPLATES: QueryTemplate[] = [
  {
    id: 'ecom-monthly-growth',
    datasetId: 'ecommerce_orders',
    title: 'Monthly Revenue & MoM Window Growth',
    badge: 'CTE + WINDOW',
    description: 'Aggregates 100,000 orders by month with LAG() MoM growth rate and average order value.',
    recommendedChart: 'area',
    xColumn: 'order_month',
    yColumns: ['net_revenue_usd', 'gross_revenue_usd'],
    sql: `WITH monthly AS (
  SELECT
    order_month,
    COUNT(*)::INT AS orders,
    ROUND(SUM(gross_revenue), 2) AS gross_revenue_usd,
    ROUND(SUM(net_revenue), 2) AS net_revenue_usd,
    ROUND(AVG(net_revenue), 2) AS avg_order_usd
  FROM ecommerce_orders
  GROUP BY order_month
)
SELECT
  order_month,
  orders,
  net_revenue_usd,
  gross_revenue_usd,
  avg_order_usd,
  ROUND(
    100.0 * (net_revenue_usd - LAG(net_revenue_usd) OVER (ORDER BY order_month))
    / NULLIF(LAG(net_revenue_usd) OVER (ORDER BY order_month), 0),
    2
  ) AS mom_growth_pct
FROM monthly
ORDER BY order_month;`,
  },
  {
    id: 'ecom-cohort-heatmap',
    datasetId: 'ecommerce_orders',
    title: 'Cohort × Region 90-Day Churn Matrix',
    badge: 'COHORT HEATMAP',
    description: 'Cross-tabulates 90-day churn rate and net revenue across signup cohorts and regions.',
    recommendedChart: 'heatmap',
    xColumn: 'region',
    matrixColumn: 'signup_cohort',
    yColumns: ['churn_rate_pct'],
    sql: `SELECT
  signup_cohort,
  region,
  COUNT(*)::INT AS orders,
  ROUND(100.0 * AVG(CASE WHEN churned_90d THEN 1.0 ELSE 0.0 END), 2) AS churn_rate_pct,
  ROUND(SUM(net_revenue), 0) AS net_revenue_usd
FROM ecommerce_orders
GROUP BY signup_cohort, region
ORDER BY signup_cohort, region;`,
  },
  {
    id: 'ecom-category-percentiles',
    datasetId: 'ecommerce_orders',
    title: 'Product Line Revenue Percentiles (P50 / P90 / P99)',
    badge: 'PERCENTILES',
    description: 'Computes median, P90, and P99 order values plus revenue share across product lines.',
    recommendedChart: 'bar',
    xColumn: 'category',
    yColumns: ['p90_order_usd', 'median_order_usd'],
    sql: `SELECT
  category,
  COUNT(*)::INT AS orders,
  ROUND(SUM(net_revenue), 0) AS total_net_usd,
  ROUND(QUANTILE_CONT(net_revenue, 0.50), 2) AS median_order_usd,
  ROUND(QUANTILE_CONT(net_revenue, 0.90), 2) AS p90_order_usd,
  ROUND(QUANTILE_CONT(net_revenue, 0.99), 2) AS p99_order_usd,
  ROUND(100.0 * SUM(net_revenue) / SUM(SUM(net_revenue)) OVER (), 2) AS revenue_share_pct
FROM ecommerce_orders
GROUP BY category
ORDER BY total_net_usd DESC;`,
  },
  {
    id: 'ecom-raw-100k',
    datasetId: 'ecommerce_orders',
    title: 'Full 100,000-Row Order Stream (Virtualized Grid)',
    badge: '100K STREAM',
    description: 'Streams all 100,000 rows into the virtualized data grid with inline column sparklines.',
    recommendedChart: 'scatter',
    xColumn: 'discount_pct',
    yColumns: ['net_revenue'],
    sql: `SELECT
  order_id,
  order_month,
  signup_cohort,
  region,
  category,
  customer_tier,
  units,
  gross_revenue,
  discount_pct,
  net_revenue,
  churn_risk_score,
  churned_90d
FROM ecommerce_orders;`,
  },
  {
    id: 'transit-hourly-commute',
    datasetId: 'bay_area_trips',
    title: 'Bay Area Hourly Commute Surge & Trip Volume',
    badge: 'TIME SERIES',
    description: 'Profiles bimodal AM/PM commute trip volume, P90 travel time, and surge pricing across 100k trips.',
    recommendedChart: 'line',
    xColumn: 'departure_hour',
    yColumns: ['trips', 'p90_duration_min'],
    sql: `SELECT
  departure_hour,
  COUNT(*)::INT AS trips,
  ROUND(AVG(duration_min), 2) AS avg_duration_min,
  ROUND(QUANTILE_CONT(duration_min, 0.90), 2) AS p90_duration_min,
  ROUND(AVG(fare_usd), 2) AS avg_fare_usd,
  ROUND(100.0 * AVG(CASE WHEN on_time THEN 1.0 ELSE 0.0 END), 1) AS on_time_pct
FROM bay_area_trips
GROUP BY departure_hour
ORDER BY departure_hour;`,
  },
  {
    id: 'transit-zone-heatmap',
    datasetId: 'bay_area_trips',
    title: 'Origin Zone × Transit Mode Demand Matrix',
    badge: 'HEATMAP',
    description: 'Slices 100,000 Bay Area trips by origin corridor and transit mode.',
    recommendedChart: 'heatmap',
    xColumn: 'transit_mode',
    matrixColumn: 'origin_zone',
    yColumns: ['trips'],
    sql: `SELECT
  origin_zone,
  transit_mode,
  COUNT(*)::INT AS trips,
  ROUND(AVG(fare_usd), 2) AS avg_fare_usd,
  ROUND(AVG(duration_min), 1) AS avg_duration_min
FROM bay_area_trips
GROUP BY origin_zone, transit_mode
ORDER BY origin_zone, transit_mode;`,
  },
  {
    id: 'transit-distance-scatter',
    datasetId: 'bay_area_trips',
    title: 'Corridor Distance vs. Fare Efficiency',
    badge: 'SCATTER',
    description: 'Compares average corridor distance against fare and P95 duration across origin-destination pairs.',
    recommendedChart: 'scatter',
    xColumn: 'avg_distance_km',
    yColumns: ['avg_fare_usd'],
    sql: `SELECT
  origin_zone || ' → ' || destination_zone AS corridor,
  COUNT(*)::INT AS trips,
  ROUND(AVG(distance_km), 2) AS avg_distance_km,
  ROUND(AVG(fare_usd), 2) AS avg_fare_usd,
  ROUND(QUANTILE_CONT(duration_min, 0.95), 1) AS p95_duration_min
FROM bay_area_trips
GROUP BY origin_zone, destination_zone
ORDER BY trips DESC
LIMIT 48;`,
  },
  {
    id: 'saas-latency-percentiles',
    datasetId: 'saas_telemetry',
    title: 'Edge PoP & Feature P50 / P95 / P99 Latency',
    badge: 'PERCENTILES',
    description: 'Calculates tail latency percentiles, cache hit ratios, and 429/503 error rates across 100k events.',
    recommendedChart: 'bar',
    xColumn: 'feature_module',
    yColumns: ['p95_latency_ms', 'p50_latency_ms'],
    sql: `SELECT
  feature_module,
  COUNT(*)::INT AS events,
  ROUND(QUANTILE_CONT(latency_ms, 0.50), 2) AS p50_latency_ms,
  ROUND(QUANTILE_CONT(latency_ms, 0.95), 2) AS p95_latency_ms,
  ROUND(QUANTILE_CONT(latency_ms, 0.99), 2) AS p99_latency_ms,
  ROUND(100.0 * AVG(CASE WHEN cache_hit THEN 1.0 ELSE 0.0 END), 1) AS cache_hit_pct,
  ROUND(100.0 * AVG(CASE WHEN http_status >= 400 THEN 1.0 ELSE 0.0 END), 2) AS error_rate_pct
FROM saas_telemetry
GROUP BY feature_module
ORDER BY p95_latency_ms DESC;`,
  },
  {
    id: 'saas-daily-moving-avg',
    datasetId: 'saas_telemetry',
    title: 'Daily Throughput & 7-Day Rolling Window',
    badge: 'WINDOW AVG',
    description: 'Computes daily event volume and a 7-day rolling window average over Q4 telemetry.',
    recommendedChart: 'line',
    xColumn: 'event_day',
    yColumns: ['daily_events', 'rolling_7d_events'],
    sql: `WITH daily AS (
  SELECT
    event_day,
    COUNT(*)::INT AS daily_events,
    ROUND(SUM(cpu_credits), 1) AS total_cpu_credits,
    ROUND(QUANTILE_CONT(latency_ms, 0.95), 2) AS p95_latency_ms
  FROM saas_telemetry
  GROUP BY event_day
)
SELECT
  event_day,
  daily_events,
  ROUND(
    AVG(daily_events) OVER (
      ORDER BY event_day
      ROWS BETWEEN 6 PRECEDING AND CURRENT ROW
    ),
    1
  ) AS rolling_7d_events,
  total_cpu_credits,
  p95_latency_ms
FROM daily
ORDER BY event_day;`,
  },
  {
    id: 'saas-pop-tier-heatmap',
    datasetId: 'saas_telemetry',
    title: 'Global PoP × Plan Tier P95 Latency Matrix',
    badge: 'HEATMAP',
    description: 'Maps P95 tail latency across 5 global edge PoPs and 4 customer plan tiers.',
    recommendedChart: 'heatmap',
    xColumn: 'plan_tier',
    matrixColumn: 'region_pop',
    yColumns: ['p95_latency_ms'],
    sql: `SELECT
  region_pop,
  plan_tier,
  COUNT(*)::INT AS events,
  ROUND(QUANTILE_CONT(latency_ms, 0.95), 2) AS p95_latency_ms,
  ROUND(SUM(cpu_credits), 1) AS cpu_credits
FROM saas_telemetry
GROUP BY region_pop, plan_tier
ORDER BY region_pop, plan_tier;`,
  },
];
