// diff 解析：多文件、多块、新文件、删除文件、无结尾换行、中文路径、二进制
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseUnifiedDiff, hunkPatch, newFilePatch, unquoteGitPath, countHunk } from '../src/agent/diff.ts'

const SAMPLE = [
  'diff --git a/src/app.js b/src/app.js',
  'index 1111111..2222222 100644',
  '--- a/src/app.js',
  '+++ b/src/app.js',
  '@@ -4,7 +4,7 @@ function a() {',
  ' line 4',
  ' line 5',
  '-old 6',
  '+new 6',
  ' line 7',
  ' line 8',
  ' line 9',
  '@@ -30,3 +30,4 @@ function b() {',
  ' line 30',
  '+added 31',
  ' line 31',
  '+added 32',
  'diff --git a/docs/new.md b/docs/new.md',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/docs/new.md',
  '@@ -0,0 +1,2 @@',
  '+first',
  '+second',
  '\\ No newline at end of file',
  'diff --git a/old.txt b/old.txt',
  'deleted file mode 100644',
  'index 4444444..0000000',
  '--- a/old.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-bye',
  'diff --git "a/\\346\\265\\213\\350\\257\\225.js" "b/\\346\\265\\213\\350\\257\\225.js"',
  'index 5555555..6666666 100644',
  '--- "a/\\346\\265\\213\\350\\257\\225.js"',
  '+++ "b/\\346\\265\\213\\350\\257\\225.js"',
  '@@ -1 +1 @@',
  '-a',
  '+b',
  'diff --git a/logo.png b/logo.png',
  'index 7777777..8888888 100644',
  'Binary files a/logo.png and b/logo.png differ',
  ''
].join('\n')

test('解析：文件、块、行号', () => {
  const files = parseUnifiedDiff(SAMPLE)
  assert.equal(files.length, 5)
  const [app, fresh, gone, chinese, logo] = files

  assert.equal(app.path, 'src/app.js')
  assert.equal(app.status, 'M')
  assert.equal(app.hunks.length, 2, '同一文件的两个块都要解析出来')
  assert.deepEqual(
    app.hunks[0].lines.map((l) => [l.type, l.oldNo, l.newNo]),
    [
      ['ctx', 4, 4], ['ctx', 5, 5], ['del', 6, null], ['add', null, 6], ['ctx', 7, 7], ['ctx', 8, 8], ['ctx', 9, 9]
    ]
  )
  assert.equal(app.hunks[1].header, '@@ -30,3 +30,4 @@ function b() {')
  assert.deepEqual(countHunk(app.hunks[1]), { additions: 2, deletions: 0 })
  assert.notEqual(app.hunks[0].id, app.hunks[1].id, '同一文件里不同块的 id 不能相同')

  assert.equal(fresh.status, 'A')
  assert.equal(fresh.hunks[0].lines[1].noNewline, true, '无结尾换行标记要落在前一行上')
  assert.equal(fresh.hunks[0].lines[0].noNewline, undefined)

  assert.equal(gone.status, 'D')
  assert.deepEqual(gone.hunks[0].lines.map((l) => l.type), ['del'])

  assert.equal(chinese.path, '测试.js', 'C 风格八进制转义的路径要还原')
  assert.equal(unquoteGitPath('"a/\\346\\265\\213"'), 'a/测')
  assert.equal(unquoteGitPath('plain/path.js'), 'plain/path.js')

  assert.equal(logo.binary, true, '二进制文件没有 @@ 行，也要被收集到')
  assert.equal(logo.hunks.length, 0)
})

test('解析：文件原始补丁文本能原样拼回', () => {
  const files = parseUnifiedDiff(SAMPLE)
  // 去掉最后一段（二进制），前面每个文件的 text 首尾相接应等于原文本
  const rebuilt = files.slice(0, 4).map((f) => f.text).join('')
  assert.equal(rebuilt, SAMPLE.slice(0, SAMPLE.indexOf('diff --git a/logo.png')))
})

test('按块重建补丁：只含文件头 + 指定块', () => {
  const [app] = parseUnifiedDiff(SAMPLE)
  const patch = hunkPatch(app, app.hunks[1])
  const expected = [
    'diff --git a/src/app.js b/src/app.js',
    'index 1111111..2222222 100644',
    '--- a/src/app.js',
    '+++ b/src/app.js',
    '@@ -30,3 +30,4 @@ function b() {',
    ' line 30',
    '+added 31',
    ' line 31',
    '+added 32',
    ''
  ].join('\n')
  assert.equal(patch, expected)
})

test('新文件合成补丁：分块、行号、无结尾换行', () => {
  const file = newFilePatch('notes.md', 'a\nb\nc\nd', { chunkSize: 3 })
  assert.equal(file.status, 'A')
  assert.equal(file.hunks.length, 2)
  assert.equal(file.hunks[0].header, '@@ -0,0 +1,3 @@')
  assert.equal(file.hunks[1].header, '@@ -0,0 +4,1 @@')
  assert.deepEqual(file.hunks[1].lines.map((l) => [l.text, l.newNo]), [['d', 4]])
  assert.equal(file.hunks[1].lines[0].noNewline, true, '最后一行没有换行符')
  assert.equal(file.hunks[0].lines[2].noNewline, undefined)
  assert.match(file.text, /^diff --git a\/notes\.md b\/notes\.md\nnew file mode 100644\n--- \/dev\/null\n\+\+\+ b\/notes\.md\n/)
})

test('新文件合成补丁：CRLF 处理跟随 crlfToLf', () => {
  const keep = newFilePatch('a.txt', 'x\r\ny\r\n', { crlfToLf: false })
  const strip = newFilePatch('a.txt', 'x\r\ny\r\n', { crlfToLf: true })
  assert.equal(keep.hunks[0].lines[0].text, 'x\r')
  assert.equal(strip.hunks[0].lines[0].text, 'x')
})
