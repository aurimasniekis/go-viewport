terraform {
  required_version = ">= 1.11"
  required_providers {
    tl = { source = "aurimasniekis/terralink" }
  }
}

variable "viewport_url" {
  type    = string
  default = "http://127.0.0.1:8090"
}

variable "viewport_token" {
  description = "An API token with terralink:manage and what the resources need."
  type        = string
  sensitive   = true
}

variable "office_password" {
  type      = string
  sensitive = true
  ephemeral = true
}

provider "tl" {
  link     = "viewport"
  endpoint = var.viewport_url
  headers  = { Authorization = "Bearer ${var.viewport_token}" }
}

resource "tl_viewport_profile" "sealed" {
  name        = "Look, do not take"
  description = "Nothing leaves the machine."
  options     = jsonencode({ clipboard = "local_to_remote", files = "disabled" })
}

resource "tl_viewport_folder" "office" {
  name   = "Office machines"
  access = ["role:viewer"]
}

resource "tl_viewport_credential" "office" {
  name     = "Office service account"
  kind     = "password"
  username = "svc-remote"
  domain   = "EXAMPLE"
  hosts    = ["*.example.com"]

  # Sent and not kept: it is in neither the state nor a plan. Raise the version
  # to send a new one.
  password_wo      = var.office_password
  password_version = 1
}

resource "tl_viewport_connection" "accounting" {
  name = "Accounting"
  host = "accounting.example.com"
  # Tried in this order when host cannot be reached.
  fallback_hosts = ["accounting-wifi.example.com"]
  folder_id      = tl_viewport_folder.office.id
  profile_id     = tl_viewport_profile.sealed.id
  credential_id  = tl_viewport_credential.office.id
  tags           = ["finance", "windows"]
}

resource "tl_viewport_certificate" "accounting" {
  host   = tl_viewport_connection.accounting.host
  sha256 = "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8"
}

output "accounting" {
  value = "${var.viewport_url}/connect/${tl_viewport_connection.accounting.id}"
}
