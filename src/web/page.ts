export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface Page {
  title: string;
  /** Extra tags for the document head. */
  head?: string;
  /** Page styles. They follow the shared ones, so they can add tokens and override rules. */
  css: string;
  body: string;
}

/**
 * The HTML document around a page: head, favicon, base font, and the color and radius tokens that
 * every page uses. All fields are inserted as they are, so the caller escapes data with escapeHtml.
 */
export function renderDocument({ title, head = "", css, body }: Page): string {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  ${head}
  <link href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable.min.css" rel="stylesheet" />
  <style>
    :root {
      --ink: #181d26;
      --body: #333840;
      --muted: #41454d;
      --hairline: #dddddd;
      --canvas: #ffffff;
      --surface-soft: #f8fafc;
      --primary: #181d26;
      --primary-active: #0d1218;
      --r-sm: 6px;
      --r-md: 10px;
      --r-lg: 12px;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      font-size: 14px;
      line-height: 1.5;
      margin: 0;
      background: var(--canvas);
      color: var(--body);
    }
    ${css}
  </style>
</head>
<body>
  ${body}
</body>
</html>`;
}
