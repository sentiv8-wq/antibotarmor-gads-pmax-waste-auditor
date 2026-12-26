/**
 * ============================================================================
 * Antibot Armor Pro — Open-Source Google Ads PMax, Display & Fake-Lead Auditor
 * ============================================================================
 * Version: 1.0.0 (Google Ads Scripts / GAQL API v24-v26 compatible)
 * License: MIT — Free to use, audit, and share (r/PPC, Agencies, In-House Teams)
 * Repository & Docs: https://antibotarmor.com/mcp-connector
 *
 * WHAT THIS SCRIPT AUDITS (100% READ-ONLY — NEVER MUTATES YOUR CAMPAIGNS):
 * 1. Performance Max Channel Split (`campaign` segmented by `ad_network_type`):
 *    Reveals hidden non-Search impression/click/cost share inside PMax and computes
 *    campaign-specific network CPM & CPC benchmarks.
 * 2. Performance Max Placement Audit (`performance_max_placement_view`):
 *    Note: Google Ads API exposes `metrics.impressions` (not clicks/cost) on PMax
 *    placements. This script weights PMax placement impressions by your actual
 *    campaign non-Search CPM to surface high-exposure `MOBILE_APPLICATION`
 *    (`mobileapp::`), MFA/junk keywords, and high-churn low-trust TLDs (`.xyz`,
 *    `.top`, `.click`, `.buzz`, `.icu`, etc.).
 * 3. Display, Video & Demand Gen Waste (`group_placement_view`):
 *    Identifies placements burning real ad spend with 0 conversions or anomalous
 *    bot-farm CTR spikes (`CTR >= 6%` on Display/Mobile Apps).
 * 4. Smart Bidding Fake-Lead Poisoning Check (`campaign` + `landing_page_view`):
 *    Flags unusually high conversion-rate bursts paired with low CPCs that often
 *    indicate synthetic lead-form bots poisoning PMax / tCPA bidding signals.
 * 5. Ready-to-Paste Account-Level Exclusion List + Optional Pre-Pixel X-Ray:
 *    Outputs a clean Google Sheet with 4 tabs (or logs top findings directly in the
 *    Scripts console if `SPREADSHEET_URL` is left blank). Optionally queries the
 *    authless read-only Antibot Armor Pro MCP diagnostic endpoint (`UrlFetchApp`)
 *    with zero account PII to classify placement batches and generate a signed
 *    7-day pre-pixel landing-page X-Ray report link.
 *
 * INSTALLATION (60 SECONDS):
 * 1. In Google Ads, go to Tools -> Bulk Actions -> Scripts -> click "+ New Script".
 * 2. Paste this entire file into the editor.
 * 3. (Optional) Create a blank Google Sheet and paste its URL into `SPREADSHEET_URL`,
 *    or leave `SPREADSHEET_URL: ''` to auto-create a brand-new Google Sheet!
 * 4. Click "Preview" (authorize read-only Ads + Sheets/UrlFetch permissions).
 * ============================================================================
 */

var CONFIG = {
  SPREADSHEET_URL: '',
  ALERT_EMAIL: '',
  DATE_RANGE: 'LAST_30_DAYS',
  PMAX_MIN_IMPRESSIONS: 50,
  DISPLAY_ZERO_CONV_MIN_COST: 15.0,
  SUSPICIOUS_DISPLAY_CTR: 0.06,
  VERTICAL: 'general',
  ENABLE_MCP_ENRICHMENT: true,
  ENABLE_LANDING_PAGE_XRAY: true,
  MCP_ENDPOINT_URL: 'https://antibotarmor.com/mcp',
  MCC_MAX_ACCOUNTS: 15
};

var HIGH_RISK_TLDS = [
  '.xyz', '.top', '.click', '.buzz', '.icu', '.loan', '.work',
  '.gq', '.tk', '.ml', '.cf', '.monster', '.fun', '.rest', '.cam', '.cfd'
];

var MFA_OR_JUNK_TOKENS = [
  'flashlight', 'wallpaper', 'horoscope', 'astrology', 'quiz', 'trivia',
  'sweepstake', 'coupon', 'solitaire', 'mahjong', 'arcade', 'coloring',
  'ringtone', 'parked', 'download-free', 'apk', 'meme', 'prank'
];

function main() {
  if (typeof AdsManagerApp !== 'undefined' && isMccExecution_()) {
    runMccAudit_();
  } else {
    var report = auditCurrentAccount_();
    writeOutputAndNotify_([report]);
  }
}

function isMccExecution_() {
  try {
    return typeof AdsManagerApp !== 'undefined' && !!AdsManagerApp.accounts;
  } catch (e) {
    return false;
  }
}

function runMccAudit_() {
  Logger.log('[Antibot Armor Auditor] Detected MCC / Manager Account context. Selecting active child accounts...');
  var accountIterator = AdsManagerApp.accounts().withLimit(CONFIG.MCC_MAX_ACCOUNTS).get();
  var allReports = [];
  while (accountIterator.hasNext()) {
    var account = accountIterator.next();
    AdsManagerApp.select(account);
    try {
      var rep = auditCurrentAccount_();
      if (rep.totalAccountCost > 0 || rep.flaggedPmaxPlacements.length > 0 || rep.flaggedDisplayPlacements.length > 0) {
        allReports.push(rep);
      }
    } catch (err) {
      Logger.log('[WARN] Skipped child account ' + account.getCustomerId() + ': ' + err);
    }
  }
  writeOutputAndNotify_(allReports);
}

function auditCurrentAccount_() {
  var currentAccount = AdsApp.currentAccount();
  var currencyCode = currentAccount.getCurrencyCode() || 'USD';
  var accountName = currentAccount.getName() || 'Google Ads Account';
  var customerIdMasked = maskCustomerId_(currentAccount.getCustomerId());

  Logger.log('====================================================================');
  Logger.log('Auditing Account: ' + accountName + ' (' + customerIdMasked + ') | Window: ' + CONFIG.DATE_RANGE);

  var campaignStats = fetchCampaignNetworkStats_();
  var pmaxPlacements = fetchAndClassifyPmaxPlacements_(campaignStats.pmaxNonSearchCpmByCampaign);
  var displayPlacements = fetchAndClassifyDisplayPlacements_();
  var primaryDomain = detectPrimaryLandingDomain_();

  var exclusionsMap = {};
  var i;
  for (i = 0; i < pmaxPlacements.flagged.length; i++) {
    var pItem = pmaxPlacements.flagged[i];
    if (pItem.exclusionTarget && !exclusionsMap[pItem.exclusionTarget]) {
      exclusionsMap[pItem.exclusionTarget] = {
        target: pItem.exclusionTarget,
        source: 'Performance Max',
        type: pItem.placementType,
        reason: pItem.reasons.join('; '),
        metricSummary: pItem.impressions + ' impr (~' + formatMoney_(pItem.estimatedCostExposure, currencyCode) + ' est. exposure)'
      };
    }
  }
  for (i = 0; i < displayPlacements.flagged.length; i++) {
    var dItem = displayPlacements.flagged[i];
    if (dItem.exclusionTarget && !exclusionsMap[dItem.exclusionTarget]) {
      exclusionsMap[dItem.exclusionTarget] = {
        target: dItem.exclusionTarget,
        source: dItem.channelType || 'Display/Video',
        type: dItem.placementType,
        reason: dItem.reasons.join('; '),
        metricSummary: formatMoney_(dItem.cost, currencyCode) + ' (' + dItem.clicks + ' clicks, ' + dItem.conversions + ' conv)'
      };
    }
  }

  var exclusionList = [];
  for (var key in exclusionsMap) {
    if (Object.prototype.hasOwnProperty.call(exclusionsMap, key)) {
      exclusionList.push(exclusionsMap[key]);
    }
  }

  var mcpInsights = {
    enabled: CONFIG.ENABLE_MCP_ENRICHMENT,
    sampleVerdict: 'SKIPPED',
    xrayRiskLevel: 'SKIPPED',
    xrayScore: '',
    signedReportUrl: '',
    modeledMonthlyWasteRange: '',
    recommendedPlan: '',
    pilotUrl: 'https://antibotarmor.com/pilot?src=gads_pmax_script'
  };

  if (CONFIG.ENABLE_MCP_ENRICHMENT) {
    mcpInsights = runMcpDiagnosticEnrichment_(exclusionList, primaryDomain, campaignStats.totalCost, campaignStats.hasPmax);
  }

  Logger.log(
    '[Summary] Total Spend: ' + formatMoney_(campaignStats.totalCost, currencyCode) +
    ' | PMax Non-Search Spend: ' + formatMoney_(campaignStats.pmaxNonSearchCost, currencyCode) +
    ' | Flagged PMax Placements: ' + pmaxPlacements.flagged.length +
    ' | Flagged Display/Video Placements: ' + displayPlacements.flagged.length +
    ' | Unique Exclusions Ready: ' + exclusionList.length
  );
  if (mcpInsights.signedReportUrl) {
    Logger.log('[Pre-Pixel Funnel X-Ray] Risk: ' + mcpInsights.xrayRiskLevel + ' (' + mcpInsights.xrayScore + '/100)');
    Logger.log('[Signed 7-Day Deep-Link Report] ' + mcpInsights.signedReportUrl);
  }

  return {
    accountName: accountName,
    customerIdMasked: customerIdMasked,
    currencyCode: currencyCode,
    primaryDomain: primaryDomain,
    totalAccountCost: campaignStats.totalCost,
    pmaxTotalCost: campaignStats.pmaxTotalCost,
    pmaxNonSearchCost: campaignStats.pmaxNonSearchCost,
    pmaxSearchPartnersCost: campaignStats.searchPartnersCost,
    conversionAnomalyCampaigns: campaignStats.anomalyCampaigns,
    totalPmaxPlacementsScanned: pmaxPlacements.totalScanned,
    flaggedPmaxPlacements: pmaxPlacements.flagged,
    flaggedPmaxEstExposure: pmaxPlacements.totalFlaggedEstExposure,
    flaggedDisplayPlacements: displayPlacements.flagged,
    flaggedDisplayDirectWaste: displayPlacements.totalFlaggedCost,
    exclusionList: exclusionList,
    mcpInsights: mcpInsights
  };
}

function fetchCampaignNetworkStats_() {
  var query =
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type, ' +
    'segments.ad_network_type, metrics.impressions, metrics.clicks, ' +
    'metrics.conversions, metrics.cost_micros ' +
    'FROM campaign ' +
    'WHERE campaign.status != "REMOVED" ' +
    'AND segments.date DURING ' + CONFIG.DATE_RANGE + ' ' +
    'AND metrics.impressions > 0';

  var totalCost = 0, pmaxTotalCost = 0, pmaxNonSearchCost = 0, searchPartnersCost = 0, hasPmax = false;
  var nonSearchAggByCamp = {}, campTotals = {};

  var rows = AdsApp.search(query);
  while (rows.hasNext()) {
    var row = rows.next();
    var campId = String(row.campaign.id);
    var campName = String(row.campaign.name || '');
    var chType = String(row.campaign.advertisingChannelType || '');
    var netType = String((row.segments && row.segments.adNetworkType) || '');
    var impr = Number(row.metrics.impressions || 0);
    var clicks = Number(row.metrics.clicks || 0);
    var conv = Number(row.metrics.conversions || 0);
    var cost = Number(row.metrics.costMicros || 0) / 1000000.0;

    totalCost += cost;
    if (netType === 'SEARCH_PARTNERS') searchPartnersCost += cost;

    if (chType === 'PERFORMANCE_MAX') {
      hasPmax = true;
      pmaxTotalCost += cost;
      if (netType !== 'SEARCH') {
        pmaxNonSearchCost += cost;
        if (!nonSearchAggByCamp[campId]) nonSearchAggByCamp[campId] = { impr: 0, cost: 0 };
        nonSearchAggByCamp[campId].impr += impr;
        nonSearchAggByCamp[campId].cost += cost;
      }
    }

    if (!campTotals[campId]) campTotals[campId] = { name: campName, channel: chType, clicks: 0, conv: 0, cost: 0 };
    campTotals[campId].clicks += clicks;
    campTotals[campId].conv += conv;
    campTotals[campId].cost += cost;
  }

  var pmaxNonSearchCpmByCampaign = {};
  for (var cid in nonSearchAggByCamp) {
    if (Object.prototype.hasOwnProperty.call(nonSearchAggByCamp, cid)) {
      var agg = nonSearchAggByCamp[cid];
      pmaxNonSearchCpmByCampaign[cid] = agg.impr > 0 ? (agg.cost / agg.impr) * 1000.0 : 4.50;
    }
  }

  var anomalyCampaigns = [];
  for (var k in campTotals) {
    if (Object.prototype.hasOwnProperty.call(campTotals, k)) {
      var c = campTotals[k];
      if (c.clicks >= 25 && c.conv >= 10) {
        var cvr = c.conv / c.clicks;
        var avgCpc = c.cost / c.clicks;
        if (cvr >= 0.35 && avgCpc <= 1.50) {
          anomalyCampaigns.push({
            name: c.name, channel: c.channel, clicks: c.clicks,
            conversions: round2_(c.conv), cvrPct: round2_(cvr * 100) + '%', avgCpc: round2_(avgCpc)
          });
        }
      }
    }
  }

  return {
    totalCost: round2_(totalCost),
    pmaxTotalCost: round2_(pmaxTotalCost),
    pmaxNonSearchCost: round2_(pmaxNonSearchCost),
    searchPartnersCost: round2_(searchPartnersCost),
    hasPmax: hasPmax,
    pmaxNonSearchCpmByCampaign: pmaxNonSearchCpmByCampaign,
    anomalyCampaigns: anomalyCampaigns
  };
}

function fetchAndClassifyPmaxPlacements_(cpmMap) {
  var flagged = [], totalScanned = 0, totalFlaggedEstExposure = 0;
  var query =
    'SELECT campaign.id, campaign.name, ' +
    'performance_max_placement_view.display_name, ' +
    'performance_max_placement_view.placement, ' +
    'performance_max_placement_view.placement_type, ' +
    'performance_max_placement_view.target_url, ' +
    'metrics.impressions ' +
    'FROM performance_max_placement_view ' +
    'WHERE segments.date DURING ' + CONFIG.DATE_RANGE + ' ' +
    'AND metrics.impressions >= ' + Number(CONFIG.PMAX_MIN_IMPRESSIONS) + ' ' +
    'ORDER BY metrics.impressions DESC LIMIT 2500';

  var rows;
  try { rows = AdsApp.search(query); } catch (err) {
    Logger.log('[INFO] performance_max_placement_view skipped or no PMax placements active: ' + err);
    return { totalScanned: 0, flagged: [], totalFlaggedEstExposure: 0 };
  }

  while (rows.hasNext()) {
    var row = rows.next();
    totalScanned++;
    var campId = String(row.campaign.id);
    var campName = String(row.campaign.name || '');
    var pv = row.performanceMaxPlacementView;
    var placement = String((pv && pv.placement) || '');
    var displayName = String((pv && pv.displayName) || '');
    var placementType = String((pv && pv.placementType) || '');
    var targetUrl = String((pv && pv.targetUrl) || '');
    var impr = Number(row.metrics.impressions || 0);

    var signals = classifyPlacementSignals_(placement, displayName, placementType, targetUrl);
    if (signals.reasons.length > 0) {
      var campCpm = cpmMap[campId] !== undefined ? cpmMap[campId] : 4.50;
      var estExposure = round2_((impr / 1000.0) * campCpm);
      totalFlaggedEstExposure += estExposure;
      flagged.push({
        campaignName: campName, placement: placement, displayName: displayName,
        placementType: placementType, impressions: impr, estimatedCostExposure: estExposure,
        reasons: signals.reasons, exclusionTarget: signals.exclusionTarget
      });
    }
  }
  return { totalScanned: totalScanned, flagged: flagged, totalFlaggedEstExposure: round2_(totalFlaggedEstExposure) };
}

function fetchAndClassifyDisplayPlacements_() {
  var flagged = [], totalFlaggedCost = 0;
  var query =
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type, ' +
    'group_placement_view.display_name, group_placement_view.placement, ' +
    'group_placement_view.placement_type, group_placement_view.target_url, ' +
    'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions ' +
    'FROM group_placement_view ' +
    'WHERE segments.date DURING ' + CONFIG.DATE_RANGE + ' ' +
    'AND metrics.clicks > 0 ORDER BY metrics.cost_micros DESC LIMIT 1500';

  var rows;
  try { rows = AdsApp.search(query); } catch (err) {
    Logger.log('[INFO] group_placement_view query skipped: ' + err);
    return { flagged: [], totalFlaggedCost: 0 };
  }

  while (rows.hasNext()) {
    var row = rows.next();
    var gpv = row.groupPlacementView;
    var placement = String((gpv && gpv.placement) || '');
    var displayName = String((gpv && gpv.displayName) || '');
    var placementType = String((gpv && gpv.placementType) || '');
    var targetUrl = String((gpv && gpv.targetUrl) || '');
    var impr = Number(row.metrics.impressions || 0);
    var clicks = Number(row.metrics.clicks || 0);
    var cost = Number(row.metrics.costMicros || 0) / 1000000.0;
    var conv = Number(row.metrics.conversions || 0);
    var ctr = impr > 0 ? clicks / impr : 0;

    var signals = classifyPlacementSignals_(placement, displayName, placementType, targetUrl);
    var reasons = signals.reasons.slice();
    if (conv === 0 && cost >= CONFIG.DISPLAY_ZERO_CONV_MIN_COST) reasons.push('zero_conversions_high_spend');
    if (clicks >= 10 && ctr >= CONFIG.SUSPICIOUS_DISPLAY_CTR && placementType !== 'YOUTUBE_VIDEO') {
      reasons.push('anomalous_display_ctr_' + round2_(ctr * 100) + 'pct');
    }

    if (reasons.length > 0) {
      totalFlaggedCost += cost;
      flagged.push({
        campaignName: String(row.campaign.name || ''), channelType: String(row.campaign.advertisingChannelType || ''),
        placement: placement, displayName: displayName, placementType: placementType,
        impressions: impr, clicks: clicks, ctrPct: round2_(ctr * 100) + '%',
        cost: round2_(cost), conversions: round2_(conv), reasons: reasons, exclusionTarget: signals.exclusionTarget
      });
    }
  }
  return { flagged: flagged, totalFlaggedCost: round2_(totalFlaggedCost) };
}

function classifyPlacementSignals_(placement, displayName, placementType, targetUrl) {
  var reasons = [];
  var lowerPl = (placement || '').toLowerCase().trim();
  var lowerTarget = (targetUrl || '').toLowerCase().trim();
  var combined = lowerPl + ' ' + (displayName || '').toLowerCase() + ' ' + lowerTarget;
  var exclusionTarget = placement;

  if (placementType === 'MOBILE_APPLICATION') {
    reasons.push('mobile_app_in_app_inventory');
    if (lowerPl.indexOf('mobileapp::') !== 0 && lowerPl) exclusionTarget = 'mobileapp::' + placement;
  }

  var hostCandidate = extractHostname_(lowerTarget || lowerPl);
  if (hostCandidate) {
    if (placementType === 'WEBSITE') exclusionTarget = hostCandidate;
    if (hostCandidate.indexOf('xn--') === 0 || hostCandidate.indexOf('.xn--') !== -1) reasons.push('punycode_idn_domain');
    for (var t = 0; t < HIGH_RISK_TLDS.length; t++) {
      if (endsWith_(hostCandidate, HIGH_RISK_TLDS[t])) {
        reasons.push('high_churn_tld_' + HIGH_RISK_TLDS[t].slice(1));
        break;
      }
    }
  }

  for (var k = 0; k < MFA_OR_JUNK_TOKENS.length; k++) {
    if (combined.indexOf(MFA_OR_JUNK_TOKENS[k]) !== -1) {
      reasons.push('mfa_or_casual_utility_signal_' + MFA_OR_JUNK_TOKENS[k]);
      break;
    }
  }
  return { reasons: reasons, exclusionTarget: exclusionTarget };
}

function detectPrimaryLandingDomain_() {
  var query =
    'SELECT landing_page_view.unexpanded_final_url, metrics.clicks FROM landing_page_view ' +
    'WHERE segments.date DURING ' + CONFIG.DATE_RANGE + ' ORDER BY metrics.clicks DESC LIMIT 5';
  try {
    var rows = AdsApp.search(query);
    while (rows.hasNext()) {
      var row = rows.next();
      var rawUrl = String((row.landingPageView && row.landingPageView.unexpandedFinalUrl) || '');
      var host = extractHostname_(rawUrl);
      if (host && host.indexOf('.') !== -1) return host;
    }
  } catch (e) {}
  return '';
}

function runMcpDiagnosticEnrichment_(exclusionList, primaryDomain, totalSpend, hasPmax) {
  var out = {
    enabled: true, sampleVerdict: 'UNAVAILABLE', xrayRiskLevel: 'NOT_RUN',
    xrayScore: '', signedReportUrl: '', modeledMonthlyWasteRange: '',
    recommendedPlan: '', pilotUrl: 'https://antibotarmor.com/pilot?src=gads_pmax_script'
  };

  var samplePlacements = [];
  for (var i = 0; i < exclusionList.length && samplePlacements.length < 100; i++) {
    samplePlacements.push(String(exclusionList[i].target).slice(0, 160));
  }
  if (samplePlacements.length > 0) {
    var sampleRes = callMcpTool_('audit_traffic_sample', { placements: samplePlacements });
    if (sampleRes && sampleRes.sample_verdict) {
      out.sampleVerdict = sampleRes.sample_verdict + ' (ratio: ' + sampleRes.suspicious_signal_ratio + ')';
    }
  }

  var roundedSpend = Math.max(500, Math.round(Number(totalSpend || 5000) / 100) * 100);
  var channels = hasPmax ? ['google_search', 'google_pmax', 'google_display'] : ['google_search', 'google_display'];
  var roiRes = callMcpTool_('estimate_ad_fraud_roi', {
    monthly_ad_spend_usd: roundedSpend, vertical: CONFIG.VERTICAL || 'general', channels: channels
  });
  if (roiRes && roiRes.modeled_exposure_range) {
    var lowW = roiRes.modeled_exposure_range.estimated_monthly_unfiltered_exposure_usd.low;
    var highW = roiRes.modeled_exposure_range.estimated_monthly_unfiltered_exposure_usd.high;
    out.modeledMonthlyWasteRange = '$' + lowW + ' - $' + highW + '/mo (' + roiRes.modeled_exposure_range.estimated_invalid_traffic_share_range + ')';
    if (roiRes.recommended_license) {
      out.recommendedPlan = roiRes.recommended_license.plan + ' (~' + roiRes.recommended_license.estimated_monthly_cost_payback_days + 'd payback)';
    }
  }

  if (CONFIG.ENABLE_LANDING_PAGE_XRAY && primaryDomain) {
    var xrayRes = callMcpTool_('xray_scan_funnel', { domain: primaryDomain });
    if (xrayRes && xrayRes.risk_summary) {
      out.xrayRiskLevel = String(xrayRes.risk_summary.risk_level || '');
      out.xrayScore = String(xrayRes.risk_summary.exposure_score_0_100 || '');
      if (xrayRes.next_actions && xrayRes.next_actions.signed_report_deep_link) out.signedReportUrl = xrayRes.next_actions.signed_report_deep_link;
      if (xrayRes.next_actions && xrayRes.next_actions.start_7_day_pilot_url) out.pilotUrl = xrayRes.next_actions.start_7_day_pilot_url;
    }
  }
  return out;
}

function callMcpTool_(toolName, toolArgs) {
  try {
    var payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: toolArgs } });
    var resp = UrlFetchApp.fetch(CONFIG.MCP_ENDPOINT_URL, {
      method: 'post', contentType: 'application/json',
      headers: { Accept: 'application/json', 'MCP-Protocol-Version': '2025-03-26' },
      payload: payload, muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) return null;
    var rpc = JSON.parse(resp.getContentText());
    if (rpc && rpc.result) {
      if (rpc.result.structuredContent) return rpc.result.structuredContent;
      if (rpc.result.content && rpc.result.content[0] && rpc.result.content[0].text) return JSON.parse(rpc.result.content[0].text);
    }
  } catch (err) {
    Logger.log('[INFO] Optional MCP enrichment call (' + toolName + ') skipped: ' + err);
  }
  return null;
}

function writeOutputAndNotify_(reports) {
  if (!reports || reports.length === 0) return;
  var ss = null;
  try {
    if (CONFIG.SPREADSHEET_URL && CONFIG.SPREADSHEET_URL.trim() !== '') {
      ss = SpreadsheetApp.openByUrl(CONFIG.SPREADSHEET_URL.trim());
    } else {
      var todayStr = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
      ss = SpreadsheetApp.create('Antibot Armor Pro — PMax & Ad Fraud Waste Audit (' + todayStr + ')');
    }
  } catch (sheetErr) {
    Logger.log('[WARN] Could not open/create Google Sheet (' + sheetErr + ').');
    return;
  }

  Logger.log('[Google Sheet Report Ready] ' + ss.getUrl());
  var summarySheet = ensureSheet_(ss, '1_Executive_Summary', true);
  var sumRows = [['Account', 'Currency', 'WindowSpend', 'PMaxTotalSpend', 'PMaxNonSearchSpend', 'SearchPartnersSpend', 'FlaggedPMaxPlacements', 'PMaxEstWasteExposure', 'DisplayZeroConvOrHighCtrCost', 'UniqueExclusionsReady', 'LandingDomain', 'PrePixelXRayRisk', 'SignedXRayReportLink', 'ModeledInvalidTrafficExposure']];
  var pmaxRows = [['Account', 'Campaign', 'Placement', 'DisplayName', 'Type', 'Impressions', 'EstNonSearchExposure', 'RiskSignals', 'ExclusionTarget']];
  var dispRows = [['Account', 'Campaign', 'Channel', 'Placement', 'Type', 'Impressions', 'Clicks', 'CTR', 'DirectCost', 'Conversions', 'RiskSignals', 'ExclusionTarget']];
  var exclRows = [['ReadyToPastePlacementExclusion', 'Account', 'SourceChannel', 'PlacementType', 'WhyFlagged', 'ObservedImpact']];

  for (var r = 0; r < reports.length; r++) {
    var rep = reports[r];
    var mcp = rep.mcpInsights || {};
    sumRows.push([rep.accountName + ' (' + rep.customerIdMasked + ')', rep.currencyCode, rep.totalAccountCost, rep.pmaxTotalCost, rep.pmaxNonSearchCost, rep.pmaxSearchPartnersCost, rep.flaggedPmaxPlacements.length, rep.flaggedPmaxEstExposure, rep.flaggedDisplayDirectWaste, rep.exclusionList.length, rep.primaryDomain || '-', mcp.xrayRiskLevel + (mcp.xrayScore ? ' (' + mcp.xrayScore + '/100)' : ''), mcp.signedReportUrl || mcp.pilotUrl || '', mcp.modeledMonthlyWasteRange || '-']);
    var j;
    for (j = 0; j < rep.flaggedPmaxPlacements.length; j++) {
      var fp = rep.flaggedPmaxPlacements[j];
      pmaxRows.push([rep.accountName, fp.campaignName, fp.placement, fp.displayName, fp.placementType, fp.impressions, fp.estimatedCostExposure, fp.reasons.join(', '), fp.exclusionTarget]);
    }
    for (j = 0; j < rep.flaggedDisplayPlacements.length; j++) {
      var fd = rep.flaggedDisplayPlacements[j];
      dispRows.push([rep.accountName, fd.campaignName, fd.channelType, fd.placement, fd.placementType, fd.impressions, fd.clicks, fd.ctrPct, fd.cost, fd.conversions, fd.reasons.join(', '), fd.exclusionTarget]);
    }
    for (j = 0; j < rep.exclusionList.length; j++) {
      var ex = rep.exclusionList[j];
      exclRows.push([ex.target, rep.accountName, ex.source, ex.type, ex.reason, ex.metricSummary]);
    }
  }

  writeTableToSheet_(summarySheet, sumRows);
  writeTableToSheet_(ensureSheet_(ss, '2_PMax_Placement_Audit', false), pmaxRows);
  writeTableToSheet_(ensureSheet_(ss, '3_Display_ZeroConv_Waste', false), dispRows);
  writeTableToSheet_(ensureSheet_(ss, '4_Ready_Exclusion_List', false), exclRows);

  var defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) { try { ss.deleteSheet(defaultSheet); } catch (e) {} }
}

function ensureSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name); else sheet.clear();
  return sheet;
}

function writeTableToSheet_(sheet, rows) {
  if (!rows || rows.length === 0) return;
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  var h = sheet.getRange(1, 1, 1, rows[0].length);
  h.setBackground('#0d1420'); h.setFontColor('#ffffff'); h.setFontWeight('bold');
  sheet.setFrozenRows(1);
}

function extractHostname_(raw) {
  if (!raw) return '';
  var s = String(raw).trim().toLowerCase();
  if (s.indexOf('mobileapp::') === 0) return '';
  var p = s.indexOf('://'); if (p !== -1) s = s.slice(p + 3);
  var sl = s.indexOf('/'); if (sl !== -1) s = s.slice(0, sl);
  var q = s.indexOf('?'); if (q !== -1) s = s.slice(0, q);
  var c = s.indexOf(':'); if (c !== -1) s = s.slice(0, c);
  if (s.indexOf('www.') === 0) s = s.slice(4);
  return s;
}

function endsWith_(str, suffix) {
  return Boolean(str && suffix && str.length >= suffix.length && str.slice(str.length - suffix.length) === suffix);
}

function round2_(num) { return Math.round(Number(num || 0) * 100) / 100; }
function formatMoney_(amount, currency) { return round2_(amount).toFixed(2) + ' ' + (currency || 'USD'); }
function maskCustomerId_(cid) { var s = String(cid || ''); return s.length <= 4 ? s : '***-***-' + s.slice(s.length - 4); }
