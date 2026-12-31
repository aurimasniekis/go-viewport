import { defineConfig } from 'vitepress'

const repository = 'https://github.com/aurimasniekis/go-viewport'

export default defineConfig({
  title: 'ViewPort',
  description: 'Browser-based remote desktop access.',
  // GitHub Pages serves a project below /<repository>/. The workflow says where.
  base: `${process.env.DOCS_BASE ?? ''}/`,
  cleanUrls: true,
  lastUpdated: true,
  ignoreDeadLinks: 'localhostLinks',
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: `${process.env.DOCS_BASE ?? ''}/logo.svg` }]],
  themeConfig: {
    logo: '/logo.svg',
    search: { provider: 'local' },
    nav: [
      { text: 'Guide', link: '/getting-started', activeMatch: '^/(?!reference/)' },
      { text: 'Reference', link: '/reference/environment', activeMatch: '^/reference/' },
    ],
    sidebar: [
      {
        text: 'Use it',
        items: [
          { text: 'Getting started', link: '/getting-started' },
          { text: 'Environment variables', link: '/reference/environment' },
          { text: 'Security', link: '/security' },
        ],
      },
      {
        text: 'Build on it',
        items: [
          { text: 'Development', link: '/development' },
          { text: 'Architecture', link: '/architecture' },
          { text: 'Backend modules', link: '/backend-modules' },
          { text: 'Frontend modules', link: '/frontend-modules' },
          { text: 'Customization', link: '/customization' },
          { text: 'Integration contracts', link: '/integration-contracts' },
        ],
      },
      { text: 'Project', items: [{ text: 'Changelog', link: '/changelog' }] },
    ],
    outline: [2, 3],
    socialLinks: [{ icon: 'github', link: repository }],
    editLink: { pattern: `${repository}/edit/main/docs/:path` },
  },
})
