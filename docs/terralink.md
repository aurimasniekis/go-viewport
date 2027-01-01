# Terraform

ViewPort has no provider of its own. The shared
[TerraLink provider](https://github.com/aurimasniekis/terraform-provider-terralink)
reads from ViewPort which resources it has. Use version 0.2 or later; an older one
says "incompatible Link contract".

A complete example is in
[`examples/terraform`](https://github.com/aurimasniekis/go-viewport/tree/main/examples/terraform):

<<< ../examples/terraform/terralink.hcl
<<< ../examples/terraform/main.tf

`fallback_hosts` of a connection is a list of
[further addresses](connections.md#several-addresses), tried in their order. Each
needs a `tl_viewport_certificate` of its own to be trusted ahead.

## Resources

| Resource | Token needs, besides `terralink:manage` and `connections:read` |
| -------- | ------------------------------------------- |
| `tl_viewport_connection` | `connections:write` |
| `tl_viewport_folder` | `folders:manage` |
| `tl_viewport_profile` | `profiles:manage` |
| `tl_viewport_credential` | `credentials:use`, `credentials:manage` |
| `tl_viewport_certificate` | `certificates:trust` |
| users, webhooks and sections of the settings | what the page needs |

Settings → TerraLink shows every resource with its attributes and an example.

- **Passwords** are write-only. They are in neither state nor plan. Raise
  `password_version` to send a new one. With `kind = "external"` Terraform never
  sees them at all.
- Only shared things are managed. Personal connections belong to people.
- An access list has to include the owner of the token, or the token needs
  `connections:all`. Otherwise it could not see what it made.
- What somebody changes by hand is shown in the next plan and set back.
- `terraform import tl_viewport_connection.name con_…` takes over what exists. The
  ID is on the page of the connection.

## Tested

With Terraform and version 0.2.0 of the provider, against a server: creating all
of the example, a plan without changes after it, a change by hand that is found
and set back, removing from the state and importing again, destroying. The
password was not in the state.
