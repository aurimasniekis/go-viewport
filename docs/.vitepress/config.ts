import { defineConfig } from 'vitepress'

const repository = 'https://github.com/aurimasniekis/go-viewport'

export default defineConfig({
  title: 'ViewPort',
  description: 'Remote desktops in the browser, from your own server.',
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
      { text: 'Guide', link: '/introduction', activeMatch: '^/(?!reference/|tour|installation|changelog)' },
      { text: 'Tour', link: '/tour' },
      { text: 'Install', link: '/installation' },
      { text: 'Reference', link: '/reference/environment', activeMatch: '^/reference/' },
    ],
    sidebar: [
      {
        text: 'Start',
        items: [
          { text: 'What is ViewPort?', link: '/introduction' },
          { text: 'Try it', link: '/getting-started' },
          { text: 'Tour in pictures', link: '/tour' },
          { text: 'Compatibility', link: '/browser-compatibility' },
        ],
      },
      {
        text: 'Operate',
        items: [
          { text: 'Installation', link: '/installation' },
          { text: 'Configuration', link: '/configuration' },
          { text: 'Environment variables', link: '/reference/environment' },
          { text: 'Reverse proxy', link: '/reverse-proxy' },
          { text: 'Cloudflare Tunnel', link: '/cloudflare-tunnel' },
          { text: 'Backup and restore', link: '/backup-restore' },
          { text: 'Troubleshooting', link: '/troubleshooting' },
        ],
      },
      {
        text: 'Desktops',
        items: [
          { text: 'Connections', link: '/connections' },
          { text: 'Profiles', link: '/connection-profiles' },
          { text: 'Display', link: '/display' },
          { text: 'Quality', link: '/quality' },
          { text: 'Keyboard', link: '/keyboard' },
          { text: 'Mouse', link: '/mouse' },
          { text: 'Touch', link: '/touch' },
          { text: 'Phones and tablets', link: '/mobile' },
          { text: 'Apps', link: '/apps' },
          { text: 'Clipboard', link: '/clipboard' },
          { text: 'Files', link: '/file-transfer' },
          { text: 'Sound', link: '/audio' },
        ],
      },
      {
        text: 'Safety',
        items: [
          { text: 'Security', link: '/security' },
          { text: 'Signing in', link: '/authentication' },
          { text: 'Permissions', link: '/authorization' },
          { text: 'Credentials', link: '/credentials' },
          { text: 'Certificates', link: '/certificates' },
          { text: 'Network rules', link: '/network-policies' },
        ],
      },
      {
        text: 'Integrations',
        items: [
          { text: 'Overview', link: '/integrations' },
          { text: 'MCP', link: '/mcp' },
          { text: 'Pulse', link: '/pulse' },
          { text: 'Terraform', link: '/terralink' },
        ],
      },
      {
        text: 'How it works',
        collapsed: true,
        items: [
          { text: 'Architecture', link: '/architecture' },
          { text: 'Decision: a native worker', link: '/adr/0001-native-worker' },
          { text: 'IronRDP', link: '/ironrdp' },
          { text: 'Capabilities', link: '/ironrdp-capabilities' },
          { text: 'Transport', link: '/transport' },
          { text: 'Life of a session', link: '/session-lifecycle' },
          { text: 'Input', link: '/input' },
          { text: 'Performance', link: '/performance' },
        ],
      },
      {
        text: 'Build on it',
        collapsed: true,
        items: [
          { text: 'Development', link: '/development' },
          { text: 'Testing', link: '/testing' },
          { text: 'Backend modules', link: '/backend-modules' },
          { text: 'Frontend modules', link: '/frontend-modules' },
          { text: 'Customization', link: '/customization' },
          { text: 'Integration contracts', link: '/integration-contracts' },
        ],
      },
      { text: 'Project', items: [{ text: 'Roadmap', link: '/roadmap' }, { text: 'Changelog', link: '/changelog' }] },
    ],
    outline: [2, 3],
    socialLinks: [{ icon: 'github', link: repository }],
    editLink: { pattern: `${repository}/edit/main/docs/:path` },
  },
})
