import test from 'node:test';
import assert from 'node:assert/strict';
import {planningMarkdown} from '../public/planning-markdown.js';

test('planning renders headings, emphasis, lists, quotes, tables, and fenced code',()=>{
  const html=planningMarkdown('## 开篇\n\n- **人物**\n- 场景\n\n> 一段引文\n\n| 方向 | 细节 |\n| --- | --- |\n| A | B |\n\n```text\n<示例>\n```');
  for(const part of ['<h2>开篇</h2>','<strong>人物</strong>','<ul>','<blockquote>','<table>','<pre><code','&lt;示例&gt;'])assert.ok(html.includes(part),part);
});

test('planning Markdown escapes HTML and disallows executable, local, and remote image URLs',()=>{
  const html=planningMarkdown('<script>alert(1)</script>\n\n[坏链接](javascript:alert%281%29) [本地](/api/jobs) ![图](https://example.com/image.png) [正常](https://example.com)');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.doesNotMatch(html,/<script|<img|href="(?:javascript:|\/api\/)/i);
  assert.match(html,/<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">正常<\/a>/);
});
