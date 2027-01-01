package app_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/aurimasniekis/terraform-provider-terralink/sdk/conformance"
	"github.com/aurimasniekis/terraform-provider-terralink/sdk/linktest"

	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/httpapi"
)

func TestTerraLink(t *testing.T) {
	s := apptest.New(t)
	admin := s.Admin()
	fixtures := conformance.Fixtures{Resources: map[string]conformance.ResourceFixture{
		"settings": {
			Create: map[string]any{"section": "general", "values": `{"instance_name":"Terraform"}`},
			Update: map[string]any{"section": "general", "values": `{"instance_name":"Terraform", "timezone":"Europe/Vilnius"}`},
		},
		"folder": {
			Create: map[string]any{"name": "Office"},
			Update: map[string]any{"name": "Offices", "access": []any{"role:viewer"}, "options": `{"files":"disabled"}`},
		},
		"profile": {
			Create: map[string]any{"name": "LAN", "options": `{ "wallpaper": true, "quality": "high" }`},
			Update: map[string]any{"name": "LAN", "description": "Fast", "options": `{"quality":"balanced"}`},
		},
		"credential": {
			Create: map[string]any{"name": "Service", "kind": "password", "username": "svc", "password_wo": "hunter2", "password_version": 1},
			Update: map[string]any{"name": "Service", "kind": "password", "username": "svc2", "hosts": []any{"*.example.com"}, "password_wo": "hunter3", "password_version": 2},
		},
		"connection": {
			Create: map[string]any{"name": "PC", "host": "pc.example.com"},
			Update: map[string]any{"name": "PC", "host": "pc2.example.com", "fallback_hosts": []any{"b.example.com", "a.example.com"}, "port": 3390, "tags": []any{"a", "b"}, "options": `{"audio": "off"}`},
		},
		"certificate": {
			Create: map[string]any{"host": "pc.example.com", "sha256": strings.Repeat("AB:", 31) + "AB"},
			Update: map[string]any{"host": "pc.example.com", "sha256": strings.Repeat("cd", 32)},
		},
		"webhook": {
			Create: map[string]any{"name": "Hook", "url": "https://hooks.example.com/a"},
			Update: map[string]any{"name": "Hook", "url": "https://hooks.example.com/b", "event_types": []any{"user.*"}, "secret_version": 2},
		},
	}}
	token := admin.Token("terralink:manage", "settings:read", "settings:manage", "webhooks:read", "webhooks:manage",
		"connections:read", "connections:write", "connections:all", "folders:manage", "profiles:manage", "credentials:manage", "certificates:trust")
	rep := linktest.Conformance(t, s.Handler(), "", s.Link(), fixtures, map[string]string{"Authorization": "Bearer " + token})
	passed := map[string]bool{}
	for _, r := range rep.Results {
		passed[r.Name] = passed[r.Name] || r.Status == conformance.Pass
	}
	for typ := range fixtures.Resources {
		for _, check := range []string{"create returns a conforming state that keeps planned values", "read returns the created instance",
			"update returns a conforming state that keeps planned values", "import by identity returns the instance"} {
			if typ == "certificate" && strings.HasPrefix(check, "update") {
				continue // another one replaces it
			}
			if !passed["resource "+typ+": "+check] {
				t.Errorf("%s: %q did not pass\n%s", typ, check, rep)
			}
		}
	}
	var info httpapi.TerraLinkInfo
	admin.Want(http.StatusOK, "GET", "/api/v1/terralink", nil, &info)
	if len(info.Resources) != len(fixtures.Resources) || info.Endpoint != s.URL {
		t.Errorf("described %d resources at %s", len(info.Resources), info.Endpoint)
	}
	for _, r := range info.Resources {
		if len(r.Attributes) == 0 || r.Example == "" || r.ImportID == "" {
			t.Errorf("%s is not described: %+v", r.Name, r)
		}
	}

	// Without terralink:manage, or the resource's own permission, nothing runs.
	path := "/terralink/v1/links/" + s.Link().ID() + "/resources/settings/read"
	body := map[string]any{"protocol": "1", "contract": s.Link().Contract(), "prior": map[string]any{"section": "general"}}
	s.Anonymous().Want(http.StatusUnauthorized, "POST", path, body, nil)
	s.WithToken(admin.Token("settings:read", "settings:manage")).Want(http.StatusForbidden, "POST", path, body, nil)
	s.WithToken(admin.Token("terralink:manage")).Want(http.StatusForbidden, "POST", path, body, nil)
}
