# Signing in to ViewPort

- **Accounts** with a password, and a second factor with a code generator.
  Recovery codes are shown once.
- **Single sign-on** with OpenID Connect: set `VIEWPORT_AUTH_OIDC_*`, see the
  [reference](reference/environment.md). The redirect address is
  `<external_url>/api/v1/auth/sso/<id>/callback`.
- **API tokens** for scripts, assistants and Terraform. A token can never open a
  session or attach to one; that needs a person in a browser.

Signing out ends the connection of that browser to its sessions at once and wipes
the picture. The remote desktops end after the grace time.

Cloudflare Access can stand in front. ViewPort does not read its assertions:
people sign in to ViewPort as well, best with the same identity provider.
