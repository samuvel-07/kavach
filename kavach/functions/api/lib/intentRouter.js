'use strict';

const INTENTS = [
  'GREETING',
  'CAPABILITIES',
  'GENERAL_CONVERSATION',
  'DATA_QUERY',
  'FOLLOW_UP',
  'ANALYTICS',
  'MAP_NAVIGATION',
  'GRAPH_NAVIGATION',
  'REPORT_REQUEST',
  'CLARIFICATION_REQUIRED',
  'UNSUPPORTED_REQUEST',
];

const GREETING_RE = /^(hi|hello|hey|good\s+(morning|afternoon|evening)|namaste|namaskara|vanakkam|hola|sup|yo|ನಮಸ್ಕಾರ)[!.,\s]*$/i;
const THANKS_RE = /^(thanks|thank\s+you|ty|appreciate\s+it|great\s+job|awesome|ok|okay|cool|got\s+it|bye|goodbye|ಧನ್ಯವಾದಗಳು)[!.,\s]*$/i;
const CAPABILITIES_RE = /\b(what can you do|how can you help|who are you|what are you|help me|your capabilities|what features|how do i use|commands|examples?|what can i ask)\b/i;
const DESTRUCTIVE_RE = /\b(delete|drop|truncate|update|insert|alter|wipe|erase|remove)\b.*\b(cases?|firs?|records?|tables?|database|datastore|rows?|data)\b/i;
const UNSUPPORTED_RE = /\b(weather|forecast|stock price|cricket score|movie|recipe|joke|poem|song|translate this essay|bitcoin|crypto|news today|who won|prime minister|capital of)\b/i;
const CRIME_CORE_RE = /\b(case|cases|fir|firs|crime|crimes|murder|robbery|dacoity|burglary|theft|snatching|molestation|cruelty|cheating|fraud|identity theft|ndps|rioting|unlawful|accused|victim|complainant|arrest|chargesheet|charge sheet|station|police|officer|ioid|zero fir|heinous|undetected|false case|trial|crime\s*no|repeat offender|\d{10,22}|ದರೋಡೆ|ಪ್ರಕರಣ|ಕೊಲೆ|ಕಳ್ಳತನ)\b/i;
const MAP_NAV_RE = /\b(open|show|go to|take me to|view|navigate to)\b.*\b(map|heatmap|heat map|hotspots?|spatial)\b/i;
const GRAPH_NAV_RE = /\b(open|show|go to|take me to|view|navigate to)\b.*\b(network|graph|link analysis|clusters?|syndicate graph)\b/i;
const REPORT_RE = /\b(export|download|generate|create|build)\b.*\b(pdf|report|briefing|summary pdf|dossier pdf)\b/i;
const ANALYTICS_RE = /\b(dashboard|trend|seasonality|seasonal|chargesheet rate|kpi|overview|distribution|compare districts|breakdown by|statistics|stats)\b/i;
const FOLLOW_UP_RE = /\b(those|them|these|same|previous|above|only heinous|filter those|break that down|among them|from that list|what about|and in)\b/i;
const DATA_DOMAIN_RE = /\b(case|cases|fir|firs|crime|crimes|murder|robbery|dacoity|burglary|theft|snatching|molestation|cruelty|cheating|fraud|identity theft|ndps|rioting|unlawful|accused|victim|victims|complainants?|arrest|arrests|chargesheet|charge sheet|district|station|police|officer|officers|ioid|zero fir|heinous|undetected|false case|trial|bengaluru|bangalore|mysuru|mysore|hubballi|hubli|ramanagara|belagavi|kalaburagi|ballari|kodagu|udupi|mangalore|dharwad|bagalkote|raichur|bidar|yadgir|vijayapura|davangere|davanagere|chitradurga|koppal|gadag|haveri|hassan|mandya|tumakuru|kolar|chikkaballapura|shivamogga|vijayanagara|crime\s*no|repeat offender|\d{10,22})\b|ಬೆಂಗಳೂರ|ಮೈಸೂರ|ಹುಬ್ಬಳ್ಳಿ|ದರೋಡೆ|ಪ್ರಕರಣ|ಕೊಲೆ|ಕಳ್ಳತನ|ಎಷ್ಟು|ತೋರಿಸಿ/i;
const AMBIGUOUS_ONLY_RE = /^(?:(?:show|list|get|find|check|give|fetch|display)(?:\s+(?:me|all|some|the))?(?:\s+(?:cases?|firs?|records?|data|details?|info|more))?|(?:details?|info|data|cases?|records?|compare|analyze|status|update|more|tell me more|explain|why))[?.!\s]*$/i;

function deterministicClassify(question, history = []) {
  const q = String(question || '').trim();
  if (!q) {
    return { intent: 'CLARIFICATION_REQUIRED', confidence: 1.0, method: 'deterministic', reason: 'Empty input' };
  }

  if (DESTRUCTIVE_RE.test(q)) {
    return { intent: 'UNSUPPORTED_REQUEST', confidence: 0.99, method: 'deterministic', reason: 'Write/delete operations are disabled (read-only access).' };
  }

  if (GREETING_RE.test(q)) {
    return { intent: 'GREETING', confidence: 0.99, method: 'deterministic', reason: 'Direct greeting' };
  }

  if (CAPABILITIES_RE.test(q)) {
    return { intent: 'CAPABILITIES', confidence: 0.96, method: 'deterministic', reason: 'Capabilities or identity query' };
  }

  if (THANKS_RE.test(q)) {
    return { intent: 'GENERAL_CONVERSATION', confidence: 0.95, method: 'deterministic', reason: 'Closing or acknowledgement' };
  }

  if (UNSUPPORTED_RE.test(q) && !CRIME_CORE_RE.test(q)) {
    return { intent: 'UNSUPPORTED_REQUEST', confidence: 0.95, method: 'deterministic', reason: 'Outside crime intelligence domain' };
  }

  if (REPORT_RE.test(q)) {
    return { intent: 'REPORT_REQUEST', confidence: 0.94, method: 'deterministic', reason: 'Report export request' };
  }

  if (MAP_NAV_RE.test(q) && !/\b(how many|count|list|which)\b/i.test(q)) {
    return { intent: 'MAP_NAVIGATION', confidence: 0.92, method: 'deterministic', reason: 'Map view navigation' };
  }

  if (GRAPH_NAV_RE.test(q) && !/\b(how many|count|which accused)\b/i.test(q)) {
    return { intent: 'GRAPH_NAVIGATION', confidence: 0.92, method: 'deterministic', reason: 'Network graph navigation' };
  }

  if (AMBIGUOUS_ONLY_RE.test(q)) {
    return { intent: 'CLARIFICATION_REQUIRED', confidence: 0.9, method: 'deterministic', reason: 'Too vague to execute a reliable query' };
  }

  if (history.length > 0 && FOLLOW_UP_RE.test(q)) {
    return { intent: 'FOLLOW_UP', confidence: 0.88, method: 'deterministic', reason: 'References prior query context' };
  }

  if (ANALYTICS_RE.test(q) && /\b(open|show|go to|view)\b/i.test(q) && /\bdashboard\b/i.test(q)) {
    return { intent: 'ANALYTICS', confidence: 0.92, method: 'deterministic', reason: 'Dashboard analytics navigation' };
  }

  if (DATA_DOMAIN_RE.test(q)) {
    if (ANALYTICS_RE.test(q)) {
      return { intent: 'ANALYTICS', confidence: 0.86, method: 'deterministic', reason: 'Analytical query over FIR records' };
    }
    return { intent: 'DATA_QUERY', confidence: 0.9, method: 'deterministic', reason: 'Matches FIR domain entities' };
  }

  if (q.split(/\s+/).length <= 3 && !/\d/.test(q)) {
    return { intent: 'CLARIFICATION_REQUIRED', confidence: 0.72, method: 'deterministic', reason: 'Short non-domain input' };
  }

  return null; // Ambiguous · allow structured LLM classification
}

const CLASSIFIER_SYSTEM_PROMPT = `Classify the user's message to the Karnataka State Police KAVACH FIR Assistant into strictly ONE JSON object:
{"intent":"<INTENT>","confidence":0.0,"reason":"short phrase"}

Valid intents (choose exactly one):
- GREETING: hello, hi, good morning
- CAPABILITIES: asking what KAVACH is or can do
- GENERAL_CONVERSATION: thanks, small talk, acknowledgements
- DATA_QUERY: factual FIR database question (counts, lists, accused, victims, officers, dates, districts, CrimeNo)
- FOLLOW_UP: refers to previous results ("filter those", "only heinous ones", "what about 2024")
- ANALYTICS: trends, comparisons, rates, distributions, dashboard KPIs
- MAP_NAVIGATION: wants to open/view the map or heatmap
- GRAPH_NAVIGATION: wants to open/view the network graph or syndicate view
- REPORT_REQUEST: wants to export/download a PDF or briefing report
- CLARIFICATION_REQUIRED: ambiguous/incomplete police query needing specifics
- UNSUPPORTED_REQUEST: unrelated domain (weather, sports, cooking) or write/delete requests

Return ONLY valid JSON. No markdown.`;

async function classifyIntent(question, history = [], llmCall = null) {
  const fast = deterministicClassify(question, history);
  if (fast) return fast;

  if (typeof llmCall === 'function') {
    try {
      const ctx = history.slice(-2).map(h => `Prev Q: ${h.question}`).join('\n');
      const raw = await llmCall(CLASSIFIER_SYSTEM_PROMPT, `${ctx ? ctx + '\n' : ''}Message: ${question}`, 120);
      const cleaned = String(raw || '').replace(/```(?:json)?|```/gi, '').trim();
      const parsed = JSON.parse(cleaned);
      if (parsed && INTENTS.includes(parsed.intent)) {
        return {
          intent: parsed.intent,
          confidence: Number(parsed.confidence) || 0.7,
          method: 'llm_classifier',
          reason: String(parsed.reason || '').slice(0, 120),
        };
      }
    } catch (_) {
      // Safe deterministic fallback if classifier LLM fails
    }
  }

  return {
    intent: 'CLARIFICATION_REQUIRED',
    confidence: 0.5,
    method: 'fallback',
    reason: 'Ambiguous request · please specify crime type, district, or date range.',
  };
}

function buildConversationalResponse(intent, language = 'en', reason = '') {
  const isKn = language === 'kn';
  switch (intent) {
    case 'GREETING':
      return {
        answer: isKn
          ? 'ನಮಸ್ಕಾರ! ನಾನು KAVACH, ಕರ್ನಾಟಕ ರಾಜ್ಯ ಪೊಲೀಸ್ ಅಪರಾಧ ಗುಪ್ತಚರ ಸಹಾಯಕ. FIR ಸಂಖ್ಯೆಗಳು, ಜಿಲ್ಲೆಗಳು, ಆರೋಪಿಗಳ ಸಂಪರ್ಕಗಳು ಅಥವಾ ಅಪರಾಧ ಪ್ರವೃತ್ತಿಗಳ ಬಗ್ಗೆ ಕೇಳಿ.'
          : 'Hello. I am KAVACH, the Karnataka State Police Crime Intelligence Assistant. You can ask about FIR counts, specific Crime Numbers, repeat offenders, district trends, or open the Map, Network, and Dashboard views.',
      };
    case 'CAPABILITIES':
      return {
        answer: isKn
          ? 'ನಾನು ಇಂಗ್ಲಿಷ್ ಮತ್ತು ಕನ್ನಡದಲ್ಲಿ FIR ಡೇಟಾಬೇಸ್ ಪ್ರಶ್ನಿಸಬಲ್ಲೆ: ಪ್ರಕರಣಗಳ ಎಣಿಕೆ, ಜಿಲ್ಲಾವಾರು ವಿಶ್ಲೇಷಣೆ, ಪುನರಾವರ್ತಿತ ಆರೋಪಿಗಳು, ಹೀನ ಅಪರಾಧಗಳು ಮತ್ತು ನಿರ್ದಿಷ್ಟ CrimeNo ವಿವರಗಳು. ನಾನು ಓದುವ (read-only) ಪ್ರಶ್ನೆಗಳನ್ನು ಮಾತ್ರ ನಡೆಸುತ್ತೇನೆ.'
          : 'I answer read-only questions over the Karnataka Police FIR database in English and Kannada: case counts, district and station rankings, repeat offenders, heinous offence filters, specific CrimeNo lookups, and trend analysis. I can also navigate you to Map, Network, and Dashboard views or export your session report. Data modifications (INSERT/UPDATE/DELETE) are strictly blocked.',
      };
    case 'GENERAL_CONVERSATION':
      return {
        answer: isKn
          ? 'ಸ್ವಾಗತ! ನಿಮಗೆ ಇನ್ನೇನಾದರೂ FIR ವಿಶ್ಲೇಷಣೆ ಬೇಕಿದ್ದರೆ ಕೇಳಿ.'
          : 'You are welcome. Let me know if you need another FIR query, case lookup, or visual analysis.',
      };
    case 'MAP_NAVIGATION':
      return {
        answer: 'Opening the Geospatial Crime Map · use Density, Hybrid, or Points mode to inspect hotspots across all 31 districts.',
        action: { type: 'navigate', page: 'map' },
      };
    case 'GRAPH_NAVIGATION':
      return {
        answer: 'Opening Network Intelligence · use Link Graph, Clusters, or Roster to inspect co-accused syndicates and shared FIRs.',
        action: { type: 'navigate', page: 'network' },
      };
    case 'REPORT_REQUEST':
      return {
        answer: 'Use "Export Chat (PDF)" in the top toolbar (or click below) to generate a formatted intelligence briefing from your verified session queries.',
        action: { type: 'export_pdf' },
      };
    case 'CLARIFICATION_REQUIRED':
      return {
        answer: reason && reason !== 'Empty input'
          ? `Could you clarify what you want to investigate? (${reason}) Try naming a crime type (e.g., robbery, chain snatching), district (e.g., Bengaluru City, Hubballi City), year (e.g., 2025), or a specific CrimeNo.`
          : 'Could you clarify your question? Try specifying a crime type, district, year, or CrimeNo · for example: "How many robbery cases were registered in 2025?"',
      };
    case 'UNSUPPORTED_REQUEST':
      return {
        answer: reason && /read-only/i.test(reason)
          ? 'That request is blocked: KAVACH enforces strict read-only access to FIR records and cannot insert, update, or delete data.'
          : 'That request is outside KAVACH’s scope. I only assist with authorized Karnataka Police FIR intelligence, spatial hotspots, co-accused networks, and case analytics.',
      };
    default:
      return null;
  }
}

module.exports = {
  INTENTS,
  deterministicClassify,
  classifyIntent,
  buildConversationalResponse,
};
