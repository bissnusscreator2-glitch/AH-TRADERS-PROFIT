import { pushDiagnosticLog } from '../adminCenterStore.ts';
import { addAuditLog } from '../store.ts';
import type { Mt5ConnectionState } from './types.ts';

export interface ClassifiedMt5Error {
  state: Mt5ConnectionState;
  message: string;
  romanUrdu: string;
  suggestedFix: string;
  failedOperation: string;
  httpStatus: number;
}

export function classifyAndLogMt5Error(params: {
  operation: string;
  err: unknown;
  traderId?: string;
  ahUid?: string;
  accountMasked?: string;
  server?: string;
  endpoint?: string;
  fallbackState?: Mt5ConnectionState;
}): ClassifiedMt5Error {
  const rawMsg =
    params.err instanceof Error
      ? params.err.message
      : typeof params.err === 'string'
      ? params.err
      : 'Unknown MT5 broker or bridge error';
  const lower = rawMsg.toLowerCase();

  let state: Mt5ConnectionState = params.fallbackState || 'BRIDGE_UNAVAILABLE';
  let romanUrdu =
    'MT5 Bridge ya broker server se rabta nahi ho saka. Bridge status aur credentials check karein.';
  let suggestedFix =
    'Admin Panel -> LIVE ACCOUNTS mein MT5 Bridge URL/Secret aur user ka Exness Login/Server verify karein.';
  let httpStatus = 502;

  if (lower.includes('timeout') || lower.includes('abort') || lower.includes('timed out')) {
    state = 'CONNECTION_TIMEOUT';
    romanUrdu =
      'MT5 Bridge ya Exness server ne muqarrar waqt mein jawab nahi diya (Connection Timeout).';
    suggestedFix =
      'MT5 Bridge server running hai ya nahi check karein aur network latency verify karein.';
    httpStatus = 504;
  } else if (
    lower.includes('invalid server') ||
    lower.includes('unknown server') ||
    lower.includes('exness-mt5') ||
    lower.includes('server name')
  ) {
    state = 'INVALID_SERVER';
    romanUrdu =
      'Aap ka Exness MT5 server name ghalat hai ya bridge par mojood nahi (maslan Exness-MT5Real9).';
    suggestedFix =
      'Exness Personal Area se exact MT5 Real server name copy kar ke dobara connect karein.';
    httpStatus = 400;
  } else if (
    lower.includes('invalid account') ||
    lower.includes('account not found') ||
    lower.includes('invalid login') ||
    lower.includes('wrong login')
  ) {
    state = 'INVALID_ACCOUNT';
    romanUrdu = 'Exness MT5 Account Login ID ghalat hai ya active nahi hai.';
    suggestedFix = 'Apna exact MT5 Real numerical Login ID verify kar ke dobara darj karein.';
    httpStatus = 400;
  } else if (
    lower.includes('invalid password') ||
    lower.includes('authentication failed') ||
    lower.includes('unauthorized') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('investor password')
  ) {
    state = 'AUTHENTICATION_FAILED';
    romanUrdu =
      'MT5 trading password ghalat hai ya aap ne read-only Investor Password diya hai (bridge auth bhi check karein).';
    suggestedFix =
      'Exness main MT5 Trading Password istemal karein (Investor password se trade execute nahi hoti).';
    httpStatus = 401;
  } else if (
    lower.includes('rejected') ||
    lower.includes('insufficient') ||
    lower.includes('margin') ||
    lower.includes('market closed') ||
    lower.includes('invalid stops') ||
    lower.includes('invalid volume') ||
    lower.includes('retcode')
  ) {
    state = 'BROKER_REJECTED_ORDER';
    romanUrdu =
      'Exness broker ne order reject kar diya (margin kam, market band, ya galat SL/TP/Lot ki wajah se).';
    suggestedFix =
      'Free Margin, Market Hours, Stop Level distance aur Lot Size check kar ke order dobara bhejein.';
    httpStatus = 400;
  } else if (lower.includes('not configured') || lower.includes('bridge url')) {
    state = 'NOT_CONFIGURED';
    romanUrdu = 'Admin ne abhi tak MT5 Bridge URL aur Secret configure nahi kiya.';
    suggestedFix = 'Admin Panel -> LIVE ACCOUNTS mein MT5 Bridge configure aur test karein.';
    httpStatus = 503;
  } else if (lower.includes('disabled by admin') || lower.includes('coming soon')) {
    state = 'COMING_SOON';
    romanUrdu = 'Live Account integration abhi Admin ki taraf se disabled / Coming Soon mode mein hai.';
    suggestedFix = 'Admin Panel -> LIVE ACCOUNTS se verified bridge ke sath integration enable karein.';
    httpStatus = 503;
  } else if (
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('bridge') ||
    lower.includes('unavailable')
  ) {
    state = 'BRIDGE_UNAVAILABLE';
    romanUrdu =
      'MT5 Bridge service band hai ya reachable nahi hai. Is wajah se Real Account sync/trade nahi ho sakta.';
    suggestedFix =
      'Dedicated Windows/Linux MT5 Python/Terminal Bridge service start karein aur Test Bridge chalayein.';
    httpStatus = 503;
  }

  const acctInfo = [params.accountMasked, params.server].filter(Boolean).join(' @ ');
  const contextLine = [
    `Operation: ${params.operation}`,
    acctInfo ? `Account: ${acctInfo}` : '',
    `State: ${state}`,
    `Roman Urdu: ${romanUrdu}`,
  ]
    .filter(Boolean)
    .join(' | ');

  pushDiagnosticLog('SERVER', state === 'BROKER_REJECTED_ORDER' ? 'WARN' : 'ERROR', `${params.operation}: ${rawMsg}`, contextLine, undefined, {
    level: state === 'BRIDGE_UNAVAILABLE' || state === 'AUTHENTICATION_FAILED' ? 'HIGH' : 'MEDIUM',
    title: `MT5 ${state.replace(/_/g, ' ')}`,
    location: `server/mt5 -> ${params.operation}`,
    affectedUser: params.endpoint?.includes('/admin') ? 'ADMIN' : 'TRADER',
    affectedSection: 'Live Account / MT5 Exness',
    endpoint: params.endpoint || '/api/trading/*',
    errorCategory: state,
    whyHappened: `${rawMsg} | ${romanUrdu}`,
    requiredFix: suggestedFix,
  });

  addAuditLog(
    params.ahUid || params.traderId || 'MT5_BRIDGE',
    `MT5_${state}`,
    acctInfo || 'BRIDGE',
    `${params.operation}: ${rawMsg}`
  );

  return {
    state,
    message: rawMsg,
    romanUrdu,
    suggestedFix,
    failedOperation: params.operation,
    httpStatus,
  };
}
