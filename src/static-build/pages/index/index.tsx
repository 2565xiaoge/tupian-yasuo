/**
 * Copyright 2020 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { h, FunctionalComponent } from 'preact';

import baseCss from 'css:./base.css';
import initialCss from 'initial-css:';
import { allSrc } from 'client-bundle:client/initial-app';
import favicon from 'url:static-build/assets/favicon.ico';
import ogImage from 'url:static-build/assets/icon-large-maskable.png';
import { escapeStyleScriptContent, siteOrigin } from 'static-build/utils';
import Intro from 'shared/prerendered-app/Intro';
interface Props {}

const Index: FunctionalComponent<Props> = () => (
  <html lang="zh-CN">
    <head>
      <meta charSet="utf-8" />
      <title>在线图片压缩</title>
      <meta
        name="description"
        content="在线图片压缩 — 在浏览器中压缩、对比和优化图片，支持批量处理。"
      />
      <meta name="twitter:card" content="summary" />
      <meta property="og:title" content="在线图片压缩" />
      <meta property="og:type" content="website" />
      {siteOrigin && <meta property="og:url" content={siteOrigin + '/'} />}
      {siteOrigin && <meta property="og:image" content={new URL(ogImage, siteOrigin).href} />}
      {siteOrigin && <meta property="og:image:alt" content="在线图片压缩应用图标" />}
      <meta
        property="og:description"
        content="在线图片压缩 — 在浏览器中压缩、对比和优化图片，支持批量处理。"
      />
      <meta
        name="viewport"
        content="width=device-width, initial-scale=1, viewport-fit=cover"
      />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <link rel="shortcut icon" href={favicon} />
      <link rel="apple-touch-icon" href={ogImage} />
      <meta name="theme-color" content="#e7efe9" media="(prefers-color-scheme: light)" />
      <meta name="theme-color" content="#15221e" media="(prefers-color-scheme: dark)" />
      <link rel="manifest" href="/manifest.json" />
      {siteOrigin && <link rel="canonical" href={siteOrigin + '/'} />}
      <style
        dangerouslySetInnerHTML={{ __html: escapeStyleScriptContent(baseCss) }}
      />
      <style
        dangerouslySetInnerHTML={{
          __html: escapeStyleScriptContent(initialCss),
        }}
      />
    </head>
    <body>
      <div id="app">
        <Intro />
        <noscript>
          <style dangerouslySetInnerHTML={{ __html:
            '#app > :first-child{display:none}#app{overflow:auto}noscript main{padding:24px;max-width:32em;margin:5vh auto;background:var(--paper);border-radius:16px;box-shadow:var(--shadow)}noscript a{display:inline-block;line-height:44px;color:var(--focus)}'
          }} />
          <main>
            <h1>请启用 JavaScript</h1>
            <p>图片压缩需要在浏览器中运行脚本。请为本站启用 JavaScript 后重新打开页面。</p>
            <a href="/">重新加载</a>
          </main>
        </noscript>
      </div>
      <script
        dangerouslySetInnerHTML={{
          __html: escapeStyleScriptContent(allSrc),
        }}
      />
    </body>
  </html>
);

export default Index;
