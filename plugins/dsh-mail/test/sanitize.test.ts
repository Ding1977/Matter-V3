import test from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeMailHtml } from '../src/protocol/sanitize.ts'

test('mail HTML is allowlisted and external images or dangerous markup never survive', () => {
  const result = sanitizeMailHtml(`<h1 onclick="steal()">Title</h1><script>alert(1)</script><p style="background:url(https://evil/x)">Hello <a href="javascript:alert(1)">bad</a> <a href="https://example.com/a" onclick="x()">good</a></p><img src="https://tracker.example/pixel.png" alt="track"><img src="cid:logo@x" alt="logo"><img src="x" onerror="x()"><iframe src="https://evil/"></iframe><form><input value="secret"></form><svg onload="x()"><text>no</text></svg><style>body{display:none}</style><table><tr><td colspan="2"><strong>cell</strong></td></tr></table>`)
  assert.equal(result.remoteImagesBlocked, 3)
  for (const bad of ['<script', 'onclick', 'onerror', 'javascript:', 'iframe', 'style=', 'onload', '<form', '<input', '<svg', '<text', '<style']) assert.equal(result.html.includes(bad), false, `must not include ${bad}: ${result.html}`)
  assert.ok(result.html.includes('<h1>Title</h1>'))
  assert.ok(result.html.includes('bad'))
  assert.ok(result.html.includes('href="https://example.com/a"'))
  assert.ok(result.html.includes('rel="noopener noreferrer nofollow"'))
  assert.ok(result.html.includes('data-blocked-src="https://tracker.example/pixel.png"'))
  assert.ok(result.html.includes('data-blocked-src="cid:logo@x"'))
  assert.ok(result.html.includes('data-dsh-mail-blocked="image"'))
  assert.ok(result.html.includes('<strong>cell</strong>'))
  assert.ok(result.html.includes('colspan="2"'))
})

test('sanitizer balances tags, escapes raw text and only inlines explicitly allowed cid images', () => {
  const result = sanitizeMailHtml('<div><b>one &amp; <i>two</div><p>3 &lt; 4 &amp;&amp; &gt;</p><img src="cid:ok@x">', { inlineImages: new Map([['ok@x', 'data:image/png;base64,AAAA']]) })
  assert.equal(result.remoteImagesBlocked, 0)
  assert.ok(result.html.includes('<div><b>one &amp; <i>two</i></b></div>'))
  assert.ok(result.html.includes('3 &lt; 4 &amp;&amp; &gt;'))
  assert.ok(result.html.includes('data-inline="true"'))
  assert.ok(result.html.includes('src="data:image/png;base64,AAAA"'))
  const text = sanitizeMailHtml('<p>a &lt;script&gt;alert(1)&lt;/script&gt; b</p>')
  assert.equal(text.html, '<p>a &lt;script&gt;alert(1)&lt;/script&gt; b</p>')
  assert.equal(sanitizeMailHtml('<div>before</div><p><b>unterminated').html, '<div>before</div><p><b>unterminated</b></p>')
  // disallowed images never become data URLs or load even when a map is supplied
  assert.equal(sanitizeMailHtml('<img src="https://x/y.png">', { inlineImages: new Map([['https://x/y.png', 'data:image/png;base64,AAAA']]) }).html.includes('src="data:'), false)
})
