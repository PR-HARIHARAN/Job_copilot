const assert = require("node:assert/strict");
const test = require("node:test");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const load = require("./load-ts.cjs");

function renderRoute(file, url, component = "default") {
  const route = new URL(url, "https://example.test");
  const module = load(file, {
    "next/link": { default: "a" },
    "next/navigation": {
      useRouter: () => ({}),
      useSearchParams: () => route.searchParams,
      usePathname: () => route.pathname,
    },
    "@/lib/supabase": {},
    "@/lib/api": {},
  });
  return renderToStaticMarkup(createElement(module[component]));
}

test("landing page links open the right form for new and returning users", () => {
  const landing = renderRoute("../components/LandingView.tsx", "/landing", "LandingView");
  const links = [...landing.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(Sign in|Start your search|Get started)/g)];
  assert.equal(links.length, 4);
  for (const [, href, label] of links) {
    assert.equal(new URL(href, "https://example.test").pathname, "/login");
    const form = renderRoute("../app/login/page.tsx", href);
    if (label === "Sign in") {
      assert.match(form, /current-password/);
      assert.doesNotMatch(form, /Confirm password/);
    } else {
      assert.match(form, /aria-pressed="true">Create account/);
      assert.match(form, /Confirm password/);
    }
  }
});

test("mobile navigation exposes account actions, chats and both secondary destinations", () => {
  const html = renderRoute("../components/layout/Sidebar.tsx", "/knowledge", "Sidebar");
  const menuId = html.match(/aria-haspopup="dialog" aria-controls="([^"]+)"/)?.[1];
  assert.ok(menuId);
  const menu = [...html.matchAll(/<dialog [^>]*>[\s\S]*?<\/dialog>/g)]
    .find(([markup]) => markup.includes('id="' + menuId + '"'))?.[0];
  assert.ok(menu);
  for (const href of ["/knowledge", "/settings", "/copilot?new=1"]) {
    assert.ok(menu.includes('href="' + href + '"'));
  }
  assert.match(menu, /Recent/);
  assert.match(menu, /aria-label="Sign out"/);
  assert.match(menu, /aria-label="Close menu"/);
});
