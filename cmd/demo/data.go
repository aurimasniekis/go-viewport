package main

import (
	"cmp"
	"context"
	"errors"
)

// people are the accounts; the first is the administrator the server starts
// with.
//
//nolint:gochecknoglobals // read-only table
var people = []struct {
	username, name, role, about string
	disabled                    bool
}{
	{username: "admin", role: "admin", about: "may do everything"},
	{username: "mara", name: "Mara Lind", role: "editor", about: "may change content, not the server"},
	{username: "tomas", name: "Tomas Berg", role: "viewer", about: "may only look"},
	{username: "oskar", name: "Oskar Wren", role: "viewer", disabled: true},
}

// fill enters the demo data. Add what your product is about here, so that
// "make demo" shows it with something in it.
func fill(ctx context.Context, url, origin, hooks string) error {
	s := site{url: url, origin: origin}
	admin := s.signIn(ctx, people[0].username)

	admin.put("/settings/general", object{"instance_name": "Demo", "timezone": ""})
	admin.put("/settings/webhooks", object{"allow_http": true, "allowed_networks": []string{"127.0.0.0/8"}})
	// Before the other data, so that its events are delivered.
	admin.post("/webhooks", object{"name": "Automation", "url": hooks + "/works", "enabled": true, "event_types": []string{}}, nil)
	admin.post("/webhooks", object{"name": "Old chat bridge", "url": hooks + "/broken", "enabled": true, "event_types": []string{"user.*"}, "max_attempts": 3}, nil)

	for _, p := range people[1:] {
		admin.post("/users", object{"username": p.username, "display_name": p.name, "roles": []string{p.role}, "disabled": p.disabled, "password": demoPassword}, nil)
	}
	if admin.err != nil {
		return admin.err // the others could not sign in
	}
	mara, tomas := s.signIn(ctx, "mara"), s.signIn(ctx, "tomas")

	library(admin, mara)

	admin.token("Terraform", 365, "*:*")
	admin.token("Status display", 30, "system:read")
	assistant := admin.token("Assistant", 90, "users:manage", "audit:read")
	admin.post("/jobs/housekeeping/run", nil, nil)
	if err := cmp.Or(admin.err, mara.err, tomas.err); err != nil {
		return err
	}
	return errors.Join(
		s.assistant(ctx, assistant, toolCall{"list_users", object{}}, toolCall{"list_audit_events", object{"limit": 5}}, toolCall{"get_user", object{"id": "nobody"}}),
	)
}

// library fills in machines that do not exist: their names end in .example,
// which nobody can register.
func library(admin, mara *person) {
	shared := func(path string) string { return path + "?shared=true" }
	thrifty := admin.add("/profiles", object{"name": "Slow line", "description": "For machines behind a mobile connection.",
		"options": object{"quality": "low_bandwidth", "fps": 15, "wallpaper": false, "animations": false}})
	locked := admin.add("/profiles", object{"name": "Look, do not take", "description": "Nothing leaves the machine.",
		"options": object{"clipboard": "local_to_remote", "files": "disabled"}})

	office := admin.add(shared("/folders"), object{"name": "Office"})
	finance := admin.add(shared("/folders"), object{"name": "Finance", "parent_id": office, "access": []string{"role:editor"}})
	lab := admin.add(shared("/folders"), object{"name": "Lab", "options": object{"require_nla": false}})

	account := admin.add(shared("/credentials"), object{"name": "Reception account", "kind": "password", "username": "reception", "domain": "OFFICE",
		"password": demoPassword, "hosts": []string{"*.office.example"}})

	reception := admin.add(shared("/connections"), object{"name": "Reception", "description": "The computer at the entrance.", "host": "reception.office.example", "folder_id": office,
		"credential_id": account, "tags": []string{"windows"}})
	meeting := admin.add(shared("/connections"), object{"name": "Meeting room", "host": "meeting.office.example", "fallback_hosts": []string{"meeting-wifi.office.example"}, "folder_id": office, "tags": []string{"windows", "touch"}})
	accounting := admin.add(shared("/connections"), object{"name": "Accounting", "description": "Close the books before the 10th.", "host": "accounting.office.example", "folder_id": finance, "profile_id": locked, "tags": []string{"windows", "critical"}})
	build := admin.add(shared("/connections"), object{"name": "Build server", "host": "build.lab.example", "folder_id": lab, "username": "ci", "tags": []string{"linux"}})
	weather := admin.add(shared("/connections"), object{"name": "Weather station", "description": "On the roof, over LTE.", "host": "192.0.2.40", "port": 3390, "folder_id": lab, "profile_id": thrifty, "tags": []string{"linux"}})
	admin.add(shared("/connections"), object{"name": "Old print server", "host": "print.office.example", "folder_id": office, "archived": true})

	home := mara.add("/connections", object{"name": "My workstation", "host": "mara.office.example", "username": "mara", "domain": "OFFICE", "tags": []string{"windows"},
		"options": object{"keyboard_layout": "0x00000427"}})
	for _, p := range []*person{admin, mara} {
		p.favorite(reception)
		p.favorite(build)
	}
	for _, id := range []string{meeting, accounting, weather} {
		admin.favorite(id)
	}
	mara.favorite(home)
}

func (p *person) favorite(id string) { p.send("PUT", "/connections/"+id+"/favorite", "", nil, nil) }
