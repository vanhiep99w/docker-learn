import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const content = path.join(root, 'content/docs');
const output = path.join(root, 'out/docs');

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? files(file) : [file];
  });
}

const pages = files(content)
  .filter((file) => /\.mdx?$/.test(file))
  .map((file) => {
    const slug = path.relative(content, file).replace(/\.mdx?$/, '');
    const htmlPath =
      slug === 'index'
        ? path.join(output, 'index.html')
        : slug.endsWith('/index')
          ? path.join(output, slug.slice(0, -'/index'.length), 'index.html')
          : path.join(output, slug, 'index.html');
    return {
      file,
      source: readFileSync(file, 'utf8'),
      htmlPath,
    };
  });

function html(page) {
  assert.ok(existsSync(page.htmlPath), `Run npm run build first: ${page.htmlPath}`);
  return readFileSync(page.htmlPath, 'utf8');
}

function fences(source, language) {
  return [
    ...source.matchAll(
      new RegExp('^```' + language + '([^\\n]*)\\n([\\s\\S]*?)^```\\s*$', 'gm'),
    ),
  ];
}

test('docs use D2 instead of Mermaid or ASCII flow diagrams', () => {
  for (const page of pages) {
    assert.equal(fences(page.source, 'mermaid').length, 0, page.file);
    for (const block of fences(page.source, 'text')) {
      // Directory, process and cgroup hierarchy trees are intentionally text, not flow diagrams.
      assert.doesNotMatch(block[2], /[┌┐╔╗→►▼▲◀]|──>/, page.file);
    }
  }
});

test('every D2 fence exports a labelled SVG in both themes, without client rendering', () => {
  let total = 0;
  let flowCount = 0;
  let stepsCount = 0;
  let tabsCount = 0;

  for (const page of pages) {
    const diagrams = fences(page.source, 'd2');
    if (!diagrams.length) continue;
    const rendered = html(page);
    total += diagrams.length;
    for (const d of diagrams) {
      if (/\bmode=flow\b/.test(d[1])) flowCount++;
      if (/\bmode=steps\b/.test(d[1])) stepsCount++;
      if (/\bmode=tabs\b/.test(d[1])) tabsCount++;
    }
    assert.ok((rendered.match(/<figure class="d2-diagram\b/g) ?? []).length >= diagrams.length, page.file);
    assert.equal((rendered.match(/<figcaption id="d2-[a-f0-9]+-caption"/g) ?? []).length, diagrams.length, page.file);
    for (const theme of ['light', 'dark']) {
      assert.ok(
        (rendered.match(new RegExp(`class="d2-diagram-${theme}"`, 'g')) ?? []).length >= diagrams.length,
        page.file,
      );
    }
  }

  assert.ok(total >= 148, `Expected at least 148 D2 diagrams, found ${total}`);
  assert.ok(flowCount >= 3, `Expected at least 3 mode=flow diagrams, found ${flowCount}`);
  assert.ok(stepsCount >= 3, `Expected at least 3 mode=steps diagrams, found ${stepsCount}`);
  assert.ok(tabsCount >= 2, `Expected at least 2 mode=tabs diagrams, found ${tabsCount}`);
});

test('flow and topology diagrams do not regress into unreadable horizontal strips', () => {
  const issues = [];
  for (const page of pages) {
    const diagrams = fences(page.source, 'd2');
    if (!diagrams.length) continue;
    const rendered = html(page);
    const hasSequence = diagrams.some((d) => /^shape:\s*sequence_diagram\s*$/m.test(d[2]));
    if (hasSequence && diagrams.length === 1) continue;
    const topLevelBlocks = rendered.split(/<div class="d2-interactive\b/).slice(1);
    assert.equal(topLevelBlocks.length, diagrams.length, page.file);
    for (const [index, diagram] of diagrams.entries()) {
      if (/^shape:\s*sequence_diagram\s*$/m.test(diagram[2])) continue;
      for (const theme of ['light', 'dark']) {
        const svgs = [...topLevelBlocks[index].matchAll(new RegExp(`class="d2-diagram-${theme}"[^>]*>\\s*(<svg\\b[^>]*>)`, 'g'))];
        assert.ok(svgs.length >= 1, `${page.file}: diagram ${index + 1}, ${theme}`);
        for (const svgMatch of svgs) {
          const viewBox = /\bviewBox="([^"]+)"/.exec(svgMatch[1]);
          assert.ok(viewBox, `${page.file}: diagram ${index + 1}, ${theme}`);
          const [, , width, height] = viewBox[1].split(/\s+/).map(Number);
          assert.ok(width > 0 && height > 0, page.file);
          if (width > 1200) {
            issues.push(`${path.relative(root, page.file)} #${index + 1} (${theme}): ${width}x${height}`);
          }
        }
      }
    }
  }
  assert.deepEqual(issues, [], `Diagrams wider than 1200px:\n${issues.join('\n')}`);
});

test('specialized docs-kit fences render components, not raw YAML code blocks', () => {
  for (const language of ['code-walkthrough', 'code-diff', 'terminal-session', 'protocol-exchange', 'span-waterfall']) {
    let count = 0;
    for (const page of pages) {
      const blocks = fences(page.source, language);
      if (!blocks.length) continue;
      count += blocks.length;
      const rendered = html(page);
      assert.equal(
        (rendered.match(new RegExp(`<figure class="${language}\\b`, 'g')) ?? []).length,
        blocks.length,
        page.file,
      );
      assert.ok(!rendered.includes(`data-language="${language}"`), page.file);
    }
    assert.ok(count > 0, `Missing example for ${language}`);
  }
});

test('static export ships no D2/WASM compiler and removes mermaid', () => {
  assert.ok(existsSync(path.join(root, 'out')), 'Run npm run build first');
  assert.deepEqual(
    files(path.join(root, 'out')).filter((file) => /\.wasm$/.test(file)),
    [],
  );
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(!pkg.dependencies.mermaid, 'mermaid should be removed from dependencies');
  assert.equal(pkg.dependencies['@vanhiep99w/docs-kit'], '0.12.0');
  const componentMap = readFileSync(path.join(root, 'src/components/mdx.tsx'), 'utf8');
  assert.doesNotMatch(
    componentMap,
    /from ['"]@vanhiep99w\/docs-kit\/(?:d2|code-walkthrough|code-diff|terminal-session|protocol-exchange|span-waterfall)['"]/,
  );
});
