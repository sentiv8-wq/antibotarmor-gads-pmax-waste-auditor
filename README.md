# Google Ads PMax, Display & Fake-Lead Waste Auditor Script (GAQL v24–v26)

Free, MIT-licensed, 100% read-only **Google Ads Script** (single account & MCC compatible) by **[Antibot Armor Pro — Global Edition](https://antibotarmor.com)**.

## What It Audits in 60 Seconds

1. **PMax Search vs. Non-Search Spend Split:** Segments `campaign` by `segments.ad_network_type` to reveal hidden non-Search spend and calculates per-campaign non-Search CPM.
2. **CPM-Weighted PMax Placement Audit:** Scans `performance_max_placement_view` using strictly supported GAQL `metrics.impressions`, weights impressions by real non-Search CPM, and flags `MOBILE_APPLICATION` (`mobileapp::`), high-churn MFA TLDs (`.xyz`, `.top`, `.click`, `.buzz`, `.icu`), Punycode IDNs, and casual game/flashlight/quiz inventory.
3. **Display / Demand Gen Zero-Conversion & Bot-CTR Detector:** Flags `group_placement_view` inventory burning real spend with `0` conversions or suspicious `>=6%` Display/App CTR bursts.
4. **4-Tab Google Sheet + Ready-to-Paste Exclusion List + Optional Pre-Pixel X-Ray:** Outputs a formatted Google Sheet and optionally checks your landing domain via `https://antibotarmor.com/mcp` (`ENABLE_MCP_ENRICHMENT: true/false`, zero Customer IDs or PII sent).

## Quick Install
1. Open Google Ads -> **Tools -> Bulk Actions -> Scripts -> + New Script**.
2. Paste `antibot_pmax_waste_auditor.js` and click **Preview**.
3. Need Day-1 protection against `30,778` YouTube Kids channels, `325` MFA seeds, `149` Mobile App categories (`mobileAppCategoryConstants/69500`), and iOS `?wbraid=` bot conversions? See https://antibotarmor.com/google-ads-pmax-protection
