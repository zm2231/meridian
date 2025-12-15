import { err, ok, Result } from "neverthrow";
import { z } from "zod";
import { parseArticle, type ParsedArticle } from "./parsers";
import { getRandomUserAgent } from "./utils";

const browserRenderingResponseSchema = z.object({
  status: z.coerce.boolean(),
  errors: z
    .array(z.object({ code: z.number(), message: z.string() }))
    .optional(),
  result: z.string(),
});

type FetchError = { type: string; error: Error | unknown };

/**
 * Fetches an article using Cloudflare's Browser Rendering API
 */
export async function getArticleWithBrowser(
  url: string
): Promise<Result<ParsedArticle, FetchError>> {
  if (!process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_API_TOKEN) {
    return err({
      type: "CONFIG_ERROR",
      error: new Error(
        "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required"
      ),
    });
  }

  try {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/browser-rendering/content`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
        },
        body: JSON.stringify({
          url,
          userAgent: getRandomUserAgent(),
          setExtraHTTPHeaders: {
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Encoding": "gzip, deflate, br",
            Connection: "keep-alive",
            DNT: "1",
            "Accept-Language": "en-US,en;q=0.5",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "none",
            "Sec-Fetch-User": "?1",
            "Upgrade-Insecure-Requests": "1",
          },
          cookies: [],
          gotoOptions: {
            waitUntil: "networkidle0",
            timeout: 30000,
            referer: "https://www.google.com/",
          },
          viewport: {
            width: 390,
            height: 844,
            deviceScaleFactor: 3,
            isMobile: true,
            hasTouch: true,
            isLandscape: false,
          },
          rejectResourceTypes: ["image", "media", "font", "websocket"],
          bestAttempt: true,
          addScriptTag: [
            // Override Intl.DateTimeFormat for consistent date formatting
            {
              content:
                "(() => { Object.defineProperty(Intl, 'DateTimeFormat', { \n    writable: true, \n    value: new Proxy(Intl.DateTimeFormat, { \n      construct: (target, args) => new target('en-US', Object.assign({}, args[1])) \n    })\n  }); })();",
            },
            // Accept cookie consent popups
            {
              content:
                "(() => { const cookieButtons = Array.from(document.querySelectorAll('button, a')).filter(el => el.textContent.toLowerCase().includes('accept') && (el.textContent.toLowerCase().includes('cookie') || el.textContent.toLowerCase().includes('consent'))); if(cookieButtons.length > 0) { cookieButtons[0].click(); } })();",
            },
            // Remove paywall elements
            {
              content:
                "(() => { const paywallElements = Array.from(document.querySelectorAll('div, section')).filter(el => el.id.toLowerCase().includes('paywall') || el.className.toLowerCase().includes('paywall') || el.id.toLowerCase().includes('subscribe') || el.className.toLowerCase().includes('subscribe')); paywallElements.forEach(el => el.remove()); document.querySelectorAll('.modal, .modal-backdrop, body > div[style*=\"position: fixed\"]').forEach(el => el.remove()); document.body.style.overflow = 'auto'; })();",
            },
            // Clean up non-content elements
            {
              content:
                '(() => { document.querySelectorAll(\'script, style, iframe, .ad, .ads, .advertisement, [class*="social"], [id*="social"], .share, .comments, aside, nav, header:not(article header), footer:not(article footer), [role="complementary"], [role="banner"], [role="navigation"], form, .related, .recommended, .newsletter, .subscription\').forEach(el => el.remove()); })();',
            },
            // Strip unnecessary attributes
            {
              content:
                "(() => { const keepAttributes = ['href', 'src', 'alt', 'title']; document.querySelectorAll('*').forEach(el => { [...el.attributes].forEach(attr => { if (!keepAttributes.includes(attr.name.toLowerCase())) { el.removeAttribute(attr.name); }}); }); })();",
            },
            // Remove empty elements
            {
              content:
                "(() => { function removeEmpty() { let removed = 0; document.querySelectorAll('div, span, p, section, article').forEach(el => { if (!el.hasChildNodes() || el.textContent.trim() === '') { el.remove(); removed++; } }); return removed; } let pass; do { pass = removeEmpty(); } while(pass > 0); })();",
            },
            // Remove simple meta tags
            {
              content:
                "(() => { document.querySelectorAll('meta').forEach(meta => { if (meta.attributes.length <= 1) { meta.remove(); } }); })();",
            },
          ],
          waitForSelector: {
            selector: "article, .article, .content, .post, #article, main",
            timeout: 5000,
          },
        }),
      }
    );

    if (!response.ok) {
      return err({
        type: "FETCH_ERROR",
        error: new Error(`Browser rendering failed: ${response.statusText}`),
      });
    }

    const parsedContent = browserRenderingResponseSchema.safeParse(
      await response.json()
    );
    if (!parsedContent.success) {
      return err({ type: "VALIDATION_ERROR", error: parsedContent.error });
    }

    const articleResult = parseArticle({ html: parsedContent.data.result });
    if (articleResult.isErr()) {
      return err({ type: "PARSE_ERROR", error: articleResult.error });
    }

    return ok(articleResult.value);
  } catch (error) {
    return err({ type: "FETCH_ERROR", error });
  }
}

/**
 * Fetches an article using a simple HTTP request
 */
export async function getArticleWithFetch(
  url: string
): Promise<Result<ParsedArticle, FetchError>> {
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": getRandomUserAgent(),
        Referer: "https://www.google.com/",
      },
    });

    if (!response.ok) {
      return err({
        type: "FETCH_ERROR",
        error: new Error(`HTTP ${response.status}: ${response.statusText}`),
      });
    }

    const articleResult = parseArticle({ html: await response.text() });
    if (articleResult.isErr()) {
      return err({ type: "PARSE_ERROR", error: articleResult.error });
    }

    return ok(articleResult.value);
  } catch (error) {
    return err({ type: "FETCH_ERROR", error });
  }
}
