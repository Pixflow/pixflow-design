import type { PixflowHtmlRuntimeScriptAudit } from './pixflow-html-source-manifest.js';

const MAX_RETAINED_VISUAL_SCRIPT_BYTES = 128 * 1024;

export function classifyPixflowHtmlScript({
  source, code, scriptType, taggedMedia, hasResource,
}: {
  source: string;
  code: string;
  scriptType: string;
  taggedMedia: boolean;
  hasResource: boolean;
}) {
  const type = String(scriptType || '').trim().toLowerCase();
  const nonExecutableData = Boolean(type && !/(?:java|ecma)script|module/i.test(type));
  const libraries = detectRuntimeLibraries(`${source}\n${code}`);
  const captureDependencyProvider = !nonExecutableData
    && /(?:^|[/_.-])jquery(?:-\d+(?:\.\d+)*)?(?:\.min)?(?:[./_-]|$)/i.test(source);
  const application = !nonExecutableData && hasApplicationScriptSignals(`${source}\n${code}`);
  const staticMediaBootstrap = taggedMedia && !source && (
    (/^\s*window\.__A\s*=/.test(code) && /\.dataset\.r\b/.test(code)
      && /\.dataset\.t\b/.test(code) && /\.dataset\.p\b/.test(code))
    || (/^\s*document\.querySelectorAll\(\s*['"]\[data-c\]['"]\s*\)/.test(code)
      && /\b__A\(e\.dataset\.c\)/.test(code))
  );
  const visual = !application && !nonExecutableData && (staticMediaBootstrap || hasVisualScriptSignals(`${source}\n${code}`));
  const frameworkBundle = !application && !nonExecutableData && hasFrameworkBundleScriptSignals(`${source}\n${code}`);
  const visualLibraryProvider = visual && libraries.length > 0 && (
    /(?:^|[/_.-])(?:gsap|scrolltrigger|three|d3|p5|lottie|swiper)(?:[./_-]|$)/i.test(source)
    || code.length > MAX_RETAINED_VISUAL_SCRIPT_BYTES
    || /(?:GreenSock\s+Animation\s+Platform|window\.gsap\s*=|function\s+Animation)/i.test(code.slice(0, 20_000))
  );
  const hydration = !application && !visual && !nonExecutableData && hasHydrationScriptSignals(`${source}\n${code}`);
  const missingLocalSource = Boolean(source && !/^(?:data:|blob:)/i.test(source) && !hasResource);

  let disposition: PixflowHtmlRuntimeScriptAudit['disposition'] = 'blocked';
  let reasonCodes = ['unsupported_or_ambiguous_script'];
  let executedDuringCapture = false;
  let retainForConversion = false;
  let finalStrategy: PixflowHtmlRuntimeScriptAudit['finalStrategy'] = 'manual_review';
  let confidence: PixflowHtmlRuntimeScriptAudit['confidence'] = 'low';
  let preserveDuringCapture = false;

  if (nonExecutableData) {
    disposition = 'capture_only';
    reasonCodes = ['non_executable_hydration_data'];
    finalStrategy = 'none';
    confidence = 'high';
    preserveDuringCapture = true;
  } else if (captureDependencyProvider) {
    // jQuery contains network primitives by design, but a declared local
    // copy is a dependency for the source page's own visual/hydration code.
    // Execute it only in the isolated, network-denied capture and never
    // carry the library into the final Bricks page.
    disposition = 'capture_only';
    reasonCodes = ['capture_dependency_provider'];
    executedDuringCapture = true;
    finalStrategy = 'none';
    confidence = 'high';
    preserveDuringCapture = true;
  } else if (application) {
    disposition = 'application';
    reasonCodes = runtimeApplicationReasonCodes(`${source}\n${code}`);
    finalStrategy = 'none';
    confidence = 'high';
  } else if (missingLocalSource) {
    disposition = 'blocked';
    reasonCodes = [/^https?:|^\/\//i.test(source) ? 'unknown_remote_script' : 'missing_declared_local_script'];
    finalStrategy = 'manual_review';
    confidence = 'low';
  } else if (visualLibraryProvider) {
    disposition = 'capture_only';
    reasonCodes = ['visual_library_provider'];
    executedDuringCapture = true;
    finalStrategy = 'library';
    confidence = 'high';
    preserveDuringCapture = true;
  } else if (frameworkBundle) {
    // Framework/module chunks often contain incidental class, style, scroll,
    // and animation tokens even though they are not standalone authored
    // page behaviour. They may participate in the network-denied hydration
    // capture, but copying them into Bricks page settings would ship a large,
    // dependency-incomplete application runtime as page JavaScript.
    disposition = 'capture_only';
    reasonCodes = ['framework_bundle_chunk'];
    executedDuringCapture = true;
    finalStrategy = 'none';
    confidence = 'high';
    preserveDuringCapture = true;
  } else if (visual) {
    const unsafeDynamicCode = /\beval\s*\(|\bnew\s+Function\b|\bimport\s*\(/.test(code);
    disposition = unsafeDynamicCode ? 'blocked' : 'visual_behavior';
    reasonCodes = unsafeDynamicCode ? ['dynamic_code_not_retained']
      : staticMediaBootstrap ? ['static_media_bootstrap'] : runtimeVisualReasonCodes(`${source}\n${code}`);
    executedDuringCapture = !unsafeDynamicCode;
    retainForConversion = !unsafeDynamicCode && new TextEncoder().encode(code).byteLength <= MAX_RETAINED_VISUAL_SCRIPT_BYTES;
    finalStrategy = unsafeDynamicCode ? 'manual_review' : (libraries.length > 0 ? 'library' : 'pixflow_js');
    confidence = unsafeDynamicCode ? 'low' : 'high';
    preserveDuringCapture = !unsafeDynamicCode;
  } else if (hydration) {
    disposition = 'capture_only';
    reasonCodes = ['framework_or_dom_hydration'];
    executedDuringCapture = true;
    finalStrategy = 'none';
    confidence = 'medium';
    preserveDuringCapture = true;
  }
  return {
    disposition, reasonCodes, libraries, executedDuringCapture,
    retainForConversion, finalStrategy, confidence, preserveDuringCapture,
  };
}

function detectRuntimeLibraries(value: string): string[] {
  const libraries: string[] = [];
  if (/\bgsap\b|GreenSock/i.test(value)) libraries.push('gsap');
  if (/ScrollTrigger|scrolltrigger|scroll-trigger/i.test(value)) libraries.push('gsap-scrolltrigger');
  if (/\bTHREE\b|three(?:\.min)?\.js/i.test(value)) libraries.push('three');
  if (/\bd3\s*\.|d3(?:\.min)?\.js/i.test(value)) libraries.push('d3');
  if (/\bp5\s*\.|p5(?:\.min)?\.js/i.test(value)) libraries.push('p5');
  if (/\blottie\b|bodymovin/i.test(value)) libraries.push('lottie');
  if (/\bSwiper\b|swiper(?:-bundle)?(?:\.min)?\.js/i.test(value)) libraries.push('swiper');
  if (/\banime\s*\(|https:\/\/esm\.sh\/animejs['"]/i.test(value)) libraries.push('anime-js');
  return libraries;
}

function hasSupportWidgetSignals(value: string): boolean {
  return /(?:intercom|\bcrisp\b|zendesk|freshchat|chatwoot|openai\/chat|\b(?:window|globalThis)\.driftt?\b|\bdriftt?\s*\.\s*(?:load|on|identify|api|widget|config)\b|\b(?:driftcdn|driftt?)\.com\b|\bdriftt?(?:\.min)?\.js\b)/i.test(value);
}

function hasApplicationScriptSignals(value: string): boolean {
  return hasSupportWidgetSignals(value) || /(?:gtag\s*\(|google-analytics|googletagmanager|segment\.|mixpanel|posthog|hotjar|fullstory|sentry|serviceWorker|sendBeacon|\bfetch\s*\(|XMLHttpRequest|\bstripe\b|paypal|checkout|captcha|recaptcha|turnstile|__CF\$cv\$params|cdn-cgi\/challenge-platform|\bauth\b|login|logout|signIn|signOut|WebSocket|EventSource|\/api\/(?:chat|auth|user|account|billing|payment)|graphql)/i.test(value);
}

function hasFrameworkBundleScriptSignals(value: string): boolean {
  return /(?:globalThis\.)?(?:TURBOPACK|webpackChunk[\w$-]*)\s*\|\||(?:globalThis\.)?(?:TURBOPACK|webpackChunk[\w$-]*)\s*\.push\s*\(|\b__webpack_require__\b|\bparcelRequire\b/i.test(value);
}

function hasVisualScriptSignals(value: string): boolean {
  return /(?:\bgsap\s*\.|ScrollTrigger|\bTHREE\b|\bd3\s*\.|\bp5\s*\.|\blottie\b|\bSwiper\b|\banime\s*\(|https:\/\/esm\.sh\/animejs['"]|requestAnimationFrame|\.animate\s*\(|getAnimations\s*\(|IntersectionObserver|classList\.(?:add|remove|toggle)|\.style\.[a-z]|setAttribute\(\s*['"](?:class|style|aria-expanded)|addEventListener\(\s*['"](?:scroll|wheel|mouseenter|mouseover|pointerenter|click))/i.test(value);
}

function hasHydrationScriptSignals(value: string): boolean {
  return /(?:webpackChunk|__NEXT_DATA__|_next\/static|ReactDOM|hydrateRoot|createRoot\s*\(|\bVue\b|createApp\s*\(|__NUXT__|angular|vite|parcelRequire|document\.(?:body|querySelector|getElementById)|innerHTML|insertAdjacentHTML|appendChild)/i.test(value);
}

function runtimeApplicationReasonCodes(value: string): string[] {
  const reasons: string[] = [];
  if (hasSupportWidgetSignals(value)) reasons.push('chat_or_support_application');
  if (/(?:gtag\s*\(|google-analytics|googletagmanager|segment\.|mixpanel|posthog|hotjar|fullstory|sentry|sendBeacon)/i.test(value)) reasons.push('analytics_or_tracking');
  if (/(?:__CF\$cv\$params|cdn-cgi\/challenge-platform|captcha|recaptcha|turnstile)/i.test(value)) reasons.push('security_or_challenge_runtime');
  if (/(?:serviceWorker|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|\/api\/|graphql)/i.test(value)) reasons.push('network_or_private_api');
  if (/(?:\bstripe\b|paypal|checkout|billing|payment|captcha|recaptcha|turnstile|\bauth\b|login|logout|signIn|signOut)/i.test(value)) reasons.push('business_or_identity_function');
  return reasons.length > 0 ? [...new Set(reasons)] : ['application_business_code'];
}

export function runtimeVisualReasonCodes(value: string): string[] {
  const reasons: string[] = [];
  if (/\bgsap\s*\.|\.animate\s*\(|requestAnimationFrame/i.test(value)) reasons.push('animation');
  if (/ScrollTrigger|IntersectionObserver|addEventListener\(\s*['"](?:scroll|wheel)/i.test(value)) reasons.push('scroll_trigger');
  if (/mouseenter|mouseover|pointerenter|\bhover\b/i.test(value)) reasons.push('hover_interaction');
  if (/classList\.|\.style\.|setAttribute\(\s*['"](?:class|style|aria-expanded)/i.test(value)) reasons.push('visual_dom_state');
  return reasons.length > 0 ? [...new Set(reasons)] : ['visual_behavior'];
}
