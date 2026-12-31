import unittest

from ci import PUBLIC, checks


class Selection(unittest.TestCase):
    def test_contributor_docs(self):
        for path in ("docs/misc/howto-release.md", "docs/readme.md", "web/README.md",
                     "deploy/private/README.md", "src/notes.md"):
            self.assertEqual(checks([path]), set(), path)
        self.assertEqual(checks(["CHANGELOG.md"]), {"site", "build", "cli", "hosting", "product"})

    def test_archives(self):
        self.assertEqual(checks(["README.md"]), {"cli"})
        self.assertEqual(checks([".agents/skills/scena/references/browser-preview.md"]),
                         {"hosting", "cli"})
        self.assertEqual(checks(["docs/misc/howto-postgres.md"]), {"hosting"})
        self.assertEqual(checks(["site/pages/install.md"]), {"site"})
        self.assertIn("docs/misc/howto-start.md", PUBLIC)
        for guide in PUBLIC:
            self.assertEqual(checks([guide]), {"site", "hosting"})

    def test_pr_90(self):
        # Representative paths from 228db52, including the fixture move.
        paths = ["packaging/hosting.sh", "packaging/check-hosting.sh", "packaging/hosting-readme.md",
                 "docs/architecture/adr/0003-isolated-preview.md", "docs/misc/howto-start.md",
                 "web/AGENTS.md", "web/e2e/review.spec.ts", "tests/fixtures/the-river-returns.html",
                 "site/guides.ts"]
        self.assertEqual(checks(paths), {"hosting", "site", "product"})

    def test_frontend_only(self):
        for path in ("web/tests/editor.test.tsx", "web/biome.json", "web/vitest.config.ts"):
            self.assertEqual(checks([path]), {"frontend"}, path)
            self.assertEqual(checks([path, "tests/runtime.rs"]), {"product"})
            self.assertEqual(checks([path, "web/src/App.tsx"]), checks(["web/src/App.tsx"]))
        self.assertEqual(checks(["scripts/check"]), {"product"})

    def test_product_only(self):
        for path in ("tests/runtime/transfer.rs", "tests/bridge.mjs", "web/e2e/catalog.spec.ts",
                     "web/playwright.config.ts"):
            self.assertEqual(checks([path]), {"product"}, path)
        self.assertEqual(checks(["tests/fixtures/proposal.html"]), {"cli", "product"})

    def test_runtime_and_release(self):
        for path in ("install.sh", "package.sh", "deploy/private/compose.yaml", "Dockerfile",
                     "packaging/publish-release.sh", "scripts/qa-postgres", "web/package.json"):
            self.assertEqual(checks([path]), {"build", "cli", "hosting", "product"}, path)
        # What the desktop app is built on is checked against it too.
        for path in ("src/main.rs", "web/src/App.tsx", "Cargo.lock",
                     ".github/workflows/release.yml"):
            self.assertEqual(checks([path]), {"build", "cli", "hosting", "product", "app"}, path)
        self.assertEqual(checks(["site/pages/install.md", "src/main.rs"]),
                         {"site", "build", "cli", "hosting", "product", "app"})

    def test_desktop_app(self):
        for path in ("app/src/main.rs", "app/Cargo.lock", "app/src/scena/guide.md",
                     "app/assets/fonts/build.py"):
            self.assertEqual(checks([path]), {"app"}, path)
        for path in ("docs/misc/howto-desktop-app.md", "web/e2e/review.spec.ts", "site/guides.ts"):
            self.assertNotIn("app", checks([path]), path)


if __name__ == "__main__":
    unittest.main()
