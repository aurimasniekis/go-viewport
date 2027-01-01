package library

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"

	"github.com/aurimasniekis/terraform-provider-terralink/sdk/link"
	"github.com/aurimasniekis/terraform-provider-terralink/sdk/protocol"
	"github.com/aurimasniekis/terraform-provider-terralink/sdk/schema"

	"github.com/aurimasniekis/go-viewport/internal/config"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/terralink"
)

// resource serves one kind of the library to Terraform. C is its state.
// Everything goes through the service, so the same rules hold as in the API;
// Terraform only manages what is shared.
type resource[C any] struct {
	what   string
	schema schema.Resource
	log    *slog.Logger
	id     func(C) string
	create func(ctx context.Context, cfg C, secret string) (C, error)
	read   func(ctx context.Context, id string, prior C) (C, error)
	update func(ctx context.Context, id string, cfg, prior C, secret string) (C, error)
	delete func(ctx context.Context, id string) error
}

type decoder interface{ Decode(v any) error }

// secretOf reads password_wo, which Terraform passes on but never stores.
func secretOf(d decoder) (string, error) {
	var c struct {
		Password *string `json:"password_wo"`
	}
	err := d.Decode(&c)
	return terralink.Deref(c.Password), err
}

func (h *resource[C]) fail(ctx context.Context, verb string, err error) error {
	return terralink.Fail(ctx, h.log, verb+" a "+h.what, err, h.schema.Attributes)
}

// Allow only checks the entrance; the service asks for the kind's permission.
func (h *resource[C]) Create(ctx context.Context, req *link.CreateRequest) (*link.CreateResponse, error) {
	if err := terralink.Allow(ctx, Read); err != nil {
		return nil, err
	}
	var cfg C
	if err := req.Planned.Decode(&cfg); err != nil {
		return nil, err
	}
	secret, err := secretOf(req.Config)
	if err != nil {
		return nil, err
	}
	out, err := h.create(ctx, cfg, secret)
	if err != nil {
		return nil, h.fail(ctx, "create", err)
	}
	return &link.CreateResponse{State: out}, nil
}

func (h *resource[C]) Read(ctx context.Context, req *link.ReadRequest) (*link.ReadResponse, error) {
	if err := terralink.Allow(ctx, Read); err != nil {
		return nil, err
	}
	var prior C
	if err := req.Prior.Decode(&prior); err != nil {
		return nil, err
	}
	out, err := h.read(ctx, h.id(prior), prior)
	if err != nil {
		return nil, h.fail(ctx, "read", err)
	}
	return &link.ReadResponse{State: out}, nil
}

func (h *resource[C]) Update(ctx context.Context, req *link.UpdateRequest) (*link.UpdateResponse, error) {
	if err := terralink.Allow(ctx, Read); err != nil {
		return nil, err
	}
	var cfg, prior C
	if err := errors.Join(req.Planned.Decode(&cfg), req.Prior.Decode(&prior)); err != nil {
		return nil, err
	}
	secret, err := secretOf(req.Config)
	if err != nil {
		return nil, err
	}
	out, err := h.update(ctx, h.id(prior), cfg, prior, secret)
	if err != nil {
		return nil, h.fail(ctx, "change", err)
	}
	return &link.UpdateResponse{State: out}, nil
}

func (h *resource[C]) Delete(ctx context.Context, req *link.DeleteRequest) error {
	if err := terralink.Allow(ctx, Read); err != nil {
		return err
	}
	id, _ := req.Prior.String("id")
	return h.fail(ctx, "delete", h.delete(ctx, id))
}

func (h *resource[C]) Import(ctx context.Context, req *link.ImportRequest) (*link.ImportResponse, error) {
	if err := terralink.Allow(ctx, Read); err != nil {
		return nil, err
	}
	var none C
	out, err := h.read(ctx, req.ID, none)
	if err != nil {
		return nil, h.fail(ctx, "import", err)
	}
	return &link.ImportResponse{State: out}, nil
}

func str(description string) *schema.Attribute {
	return &schema.Attribute{Type: schema.TypeString, Optional: true, Computed: true, Default: "", Description: description}
}

func set(description string) *schema.Attribute {
	return &schema.Attribute{Type: schema.TypeSet, Element: &schema.TypeSpec{Type: schema.TypeString}, Optional: true, Description: description}
}

func idAttr() *schema.Attribute {
	return &schema.Attribute{Type: schema.TypeString, Computed: true, Stable: true, Description: "The ID ViewPort gave it."}
}

func nameAttr() *schema.Attribute {
	return &schema.Attribute{Type: schema.TypeString, Required: true, Description: "The name people see.",
		Validators: &schema.Validators{MinLength: terralink.Ptr(int64(1)), MaxLength: terralink.Ptr(int64(100)), Pattern: `^\S(.*\S)?$`}}
}

func optionsAttr() *schema.Attribute {
	return &schema.Attribute{Type: schema.TypeString, Optional: true,
		Description: "Options as JSON, written with jsonencode(). What it leaves out is inherited. The fields are those of options in the API."}
}

func typeName(id string) string { return "tl_" + config.Ident() + "_" + id }

func definition(summary, md, hcl string, attrs map[string]*schema.Attribute) schema.Resource {
	return schema.Resource{
		Docs:       schema.Docs{Summary: summary, Category: "Library", DescriptionMD: md, Examples: []schema.Example{{HCL: hcl}}},
		Identity:   schema.Identity{Attributes: []string{"id"}, ImportIDDescription: "its ID, as the address of its page or the API shows it"},
		Lifecycle:  schema.Lifecycle{Update: true, Import: true},
		Attributes: attrs,
	}
}

// readOptions decodes the JSON of an options attribute.
func readOptions(s *string) (o options.Options, err error) {
	if s == nil || *s == "" {
		return o, nil
	}
	if err := json.Unmarshal([]byte(*s), &o); err != nil {
		return o, link.InvalidArgument("/options", "options is not the JSON of options: "+err.Error(), "")
	}
	var all map[string]any
	if err := json.Unmarshal([]byte(*s), &all); err != nil {
		return o, link.InvalidArgument("/options", "options must be a JSON object", "")
	}
	for _, n := range o.Names() {
		delete(all, n)
	}
	for n, v := range all {
		if v != nil {
			return o, link.InvalidArgument("/options", "there is no option "+n, "")
		}
	}
	return o, nil
}

// writeOptions keeps the text of prior while it means the same, so that
// spacing and order make no difference to a plan.
func writeOptions(o options.Options, prior *string) *string {
	if old, err := readOptions(prior); err == nil && reflect.DeepEqual(old, o) {
		return prior
	}
	s := o.Stored()
	return &s
}

func notShared(what string) error {
	return link.Errorf(protocol.CodePermissionDenied, "this %s belongs to a person; Terraform manages only shared ones", what)
}

type connectionState struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Description   string   `json:"description"`
	Host          string   `json:"host"`
	FallbackHosts []string `json:"fallback_hosts"`
	Port          int64    `json:"port"`
	FolderID      string   `json:"folder_id"`
	ProfileID     string   `json:"profile_id"`
	CredentialID  string   `json:"credential_id"`
	Username      string   `json:"username"`
	Domain        string   `json:"domain"`
	Tags          []string `json:"tags"`
	Access        []string `json:"access"`
	Options       *string  `json:"options"`
	Archived      bool     `json:"archived"`
}

func connectionOf(x Connection, p connectionState) connectionState {
	return connectionState{ID: x.ID, Name: x.Name, Description: x.Description, Host: x.Host, FallbackHosts: terralink.OptionalList(x.FallbackHosts, p.FallbackHosts), Port: int64(x.Port), FolderID: x.FolderID, ProfileID: x.ProfileID,
		CredentialID: x.CredentialID, Username: x.Username, Domain: x.Domain, Tags: terralink.OptionalList(x.Tags, p.Tags), Access: terralink.OptionalList(x.Access, p.Access),
		Options: writeOptions(x.Options, p.Options), Archived: x.Archived}
}

func (c connectionState) input() (ConnectionInput, error) {
	o, err := readOptions(c.Options)
	return ConnectionInput{Name: c.Name, Description: c.Description, Host: c.Host, FallbackHosts: c.FallbackHosts, Port: int(c.Port), FolderID: c.FolderID, ProfileID: c.ProfileID,
		CredentialID: c.CredentialID, Username: c.Username, Domain: c.Domain, Tags: c.Tags, Access: c.Access, Options: o, Archived: c.Archived}, err
}

type folderState struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	ParentID string   `json:"parent_id"`
	Access   []string `json:"access"`
	Options  *string  `json:"options"`
}

func folderOf(x Folder, p folderState) folderState {
	return folderState{ID: x.ID, Name: x.Name, ParentID: x.ParentID, Access: terralink.OptionalList(x.Access, p.Access), Options: writeOptions(x.Options, p.Options)}
}

type profileState struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Options     *string `json:"options"`
}

func profileOf(x Profile, p profileState) profileState {
	return profileState{ID: x.ID, Name: x.Name, Description: x.Description, Options: writeOptions(x.Options, p.Options)}
}

type credentialState struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	Kind            string   `json:"kind"`
	Username        string   `json:"username"`
	Domain          string   `json:"domain"`
	Reference       string   `json:"reference"`
	Hosts           []string `json:"hosts"`
	PasswordWO      *string  `json:"password_wo"`
	PasswordVersion *int64   `json:"password_version"`
}

func credentialOf(x Credential, p credentialState) credentialState {
	return credentialState{ID: x.ID, Name: x.Name, Kind: x.Kind, Username: x.Username, Domain: x.Domain, Reference: x.Reference,
		Hosts: terralink.OptionalList(x.Hosts, p.Hosts), PasswordVersion: p.PasswordVersion}
}

type certificateState struct {
	ID     string `json:"id"`
	Host   string `json:"host"`
	Port   int64  `json:"port"`
	SHA256 string `json:"sha256"`
}

func certificateOf(x Certificate, p certificateState) certificateState {
	c := certificateState{ID: x.ID, Host: x.Host, Port: int64(x.Port), SHA256: x.SHA256}
	if fp, ok := Fingerprint(p.SHA256); ok && fp == x.SHA256 {
		c.SHA256 = p.SHA256 // as it was written, with colons or not
	}
	return c
}

// TerraLink declares the library to Terraform. Policies, limits and the rules
// of destinations are sections of the settings resource.
func (s *Service) TerraLink(l *link.Link, log *slog.Logger) error {
	const need = "The token needs `terralink:manage`, `connections:read` and "
	port := &schema.Attribute{Type: schema.TypeInt64, Optional: true, Computed: true, Default: int64(3389), Description: "TCP port.",
		Validators: &schema.Validators{Min: terralink.Ptr(int64(1)), Max: terralink.Ptr(int64(65535))}}
	connection := &resource[connectionState]{what: "connection", log: log, id: func(c connectionState) string { return c.ID },
		schema: definition("A shared connection of the library.", need+"`connections:write`. A credential whose `hosts` do not cover the machine also needs `credentials:manage`.",
			`resource "`+typeName("connection")+`" "accounting" {
  name          = "Accounting"
  host          = "accounting.example.com"
  folder_id     = `+typeName("folder")+`.office.id
  profile_id    = `+typeName("profile")+`.lan.id
  credential_id = `+typeName("credential")+`.office.id
  tags          = ["finance"]
  access        = ["role:editor"]
  options       = jsonencode({ clipboard = "remote_to_local" })
}`, map[string]*schema.Attribute{
				"id": idAttr(), "name": nameAttr(), "description": str("What the machine is for."),
				"host": {Type: schema.TypeString, Required: true, Description: "Name or address of the machine, in lower case.", Validators: &schema.Validators{Pattern: `^[a-z0-9._:-]+$`}},
				"fallback_hosts": {Type: schema.TypeList, Element: &schema.TypeSpec{Type: schema.TypeString}, Optional: true, Validators: &schema.Validators{MaxItems: terralink.Ptr(int64(maxFallbackHosts))},
					Description: "Further names or addresses of the same machine, in lower case. They are tried in this order when host cannot be reached."},
				"port": port, "folder_id": str("Shared folder it is in."), "profile_id": str("Profile it inherits options from."),
				"credential_id": str("Shared credential to sign in with. Empty: people are asked."), "username": str("User name to offer when no credential is set."),
				"domain": str("Domain of that user."), "tags": set("Lower-case letters, digits and dashes."),
				"access": set("Who sees it, as role:<role> or user:<id>. Unset: as its folder."), "options": optionsAttr(),
				"archived": {Type: schema.TypeBool, Optional: true, Computed: true, Default: false, Description: "Keep it out of the library."},
			}),
		create: func(ctx context.Context, c connectionState, _ string) (connectionState, error) {
			in, err := c.input()
			if err != nil {
				return c, err
			}
			x, err := s.CreateConnection(ctx, in, true)
			return connectionOf(x, c), err
		},
		read: func(ctx context.Context, id string, p connectionState) (connectionState, error) {
			x, err := s.Connection(ctx, id)
			if err == nil && !x.Shared {
				err = notShared("connection")
			}
			return connectionOf(x, p), err
		},
		update: func(ctx context.Context, id string, c, _ connectionState, _ string) (connectionState, error) {
			in, err := c.input()
			if err != nil {
				return c, err
			}
			x, err := s.UpdateConnection(ctx, id, in, nil)
			return connectionOf(x, c), err
		},
		delete: s.DeleteConnection,
	}
	folder := &resource[folderState]{what: "folder", log: log, id: func(c folderState) string { return c.ID },
		schema: definition("A shared folder. Its connections inherit its options and access.", need+"`folders:manage`.",
			`resource "`+typeName("folder")+`" "office" {
  name    = "Office"
  access  = ["role:viewer"]
  options = jsonencode({ files = "disabled" })
}`, map[string]*schema.Attribute{"id": idAttr(), "name": nameAttr(), "parent_id": str("Folder it is in. Empty: the top."),
				"access": set("Who sees it, as role:<role> or user:<id>. Unset: as its parent, and at the top everyone."), "options": optionsAttr()}),
		create: func(ctx context.Context, c folderState, _ string) (folderState, error) {
			o, err := readOptions(c.Options)
			if err != nil {
				return c, err
			}
			x, err := s.CreateFolder(ctx, FolderInput{Name: c.Name, ParentID: c.ParentID, Access: c.Access, Options: o}, true)
			return folderOf(x, c), err
		},
		read: func(ctx context.Context, id string, p folderState) (folderState, error) {
			x, err := s.Folder(ctx, id)
			if err == nil && !x.Shared {
				err = notShared("folder")
			}
			return folderOf(x, p), err
		},
		update: func(ctx context.Context, id string, c, _ folderState, _ string) (folderState, error) {
			o, err := readOptions(c.Options)
			if err != nil {
				return c, err
			}
			x, err := s.UpdateFolder(ctx, id, FolderInput{Name: c.Name, ParentID: c.ParentID, Access: c.Access, Options: o}, nil)
			return folderOf(x, c), err
		},
		delete: s.DeleteFolder,
	}
	profile := &resource[profileState]{what: "profile", log: log, id: func(c profileState) string { return c.ID },
		schema: definition("A connection profile: options that connections share.", need+"`profiles:manage`.",
			`resource "`+typeName("profile")+`" "lan" {
  name    = "Local network"
  options = jsonencode({ quality = "high", wallpaper = true })
}`, map[string]*schema.Attribute{"id": idAttr(), "name": nameAttr(), "description": str("When to use it."), "options": optionsAttr()}),
		read: func(ctx context.Context, id string, p profileState) (profileState, error) {
			x, err := s.Profile(ctx, id)
			return profileOf(x, p), err
		},
		delete: func(ctx context.Context, id string) error {
			if err := terralink.Allow(ctx, ProfilesManage); err != nil {
				return err
			}
			return s.DeleteProfile(ctx, id)
		},
	}
	saveProfile := func(ctx context.Context, id string, c profileState) (profileState, error) {
		if err := terralink.Allow(ctx, ProfilesManage); err != nil {
			return c, err
		}
		o, err := readOptions(c.Options)
		if err != nil {
			return c, err
		}
		x, err := s.SaveProfile(ctx, id, ProfileInput{Name: c.Name, Description: c.Description, Options: o}, nil)
		return profileOf(x, c), err
	}
	profile.create = func(ctx context.Context, c profileState, _ string) (profileState, error) {
		return saveProfile(ctx, "", c)
	}
	profile.update = func(ctx context.Context, id string, c, _ profileState, _ string) (profileState, error) {
		return saveProfile(ctx, id, c)
	}
	credentialIn := func(c credentialState, secret string) CredentialInput {
		return CredentialInput{Name: c.Name, Kind: c.Kind, Username: c.Username, Domain: c.Domain, Reference: c.Reference, Hosts: c.Hosts, Password: secret}
	}
	credential := &resource[credentialState]{what: "credential", log: log, id: func(c credentialState) string { return c.ID },
		schema: definition("A shared credential. Its password is never in the state.", need+"`credentials:manage`.\n\n"+
			"`password_wo` is write-only: Terraform sends it and does not store it. Raise `password_version` to send it again. "+
			"With `kind = \"external\"` ViewPort reads the password from the file `reference` in its secrets directory, and Terraform never sees it.",
			`resource "`+typeName("credential")+`" "office" {
  name             = "Office service account"
  kind             = "password"
  username         = "svc-remote"
  domain           = "EXAMPLE"
  hosts            = ["*.example.com"]
  password_wo      = var.office_password
  password_version = 1
}`, map[string]*schema.Attribute{"id": idAttr(), "name": nameAttr(),
				"kind":     {Type: schema.TypeString, Required: true, Description: "password or external.", Validators: &schema.Validators{OneOf: []string{"password", "external"}}},
				"username": str("User name on the machines."), "domain": str("Domain of the user."), "reference": str("File in the secrets directory, for the external kind."),
				"hosts":            set("Hosts it may be used for, as names, patterns or networks."),
				"password_wo":      {Type: schema.TypeString, Optional: true, WriteOnly: true, Sensitive: true, Description: "The password, for the password kind."},
				"password_version": {Type: schema.TypeInt64, Optional: true, Description: "Raise it to send the password again."}}),
		create: func(ctx context.Context, c credentialState, secret string) (credentialState, error) {
			x, err := s.CreateCredential(ctx, credentialIn(c, secret), true)
			return credentialOf(x, c), err
		},
		read: func(ctx context.Context, id string, p credentialState) (credentialState, error) {
			x, err := s.Credential(ctx, id)
			if err == nil && !x.Shared {
				err = notShared("credential")
			}
			return credentialOf(x, p), err
		},
		update: func(ctx context.Context, id string, c, prior credentialState, secret string) (credentialState, error) {
			if terralink.Deref(c.PasswordVersion) == terralink.Deref(prior.PasswordVersion) && c.Kind == prior.Kind {
				secret = ""
			}
			x, err := s.UpdateCredential(ctx, id, credentialIn(c, secret), nil)
			return credentialOf(x, c), err
		},
		delete: s.DeleteCredential,
	}
	fixed := schema.Validators{Pattern: `^[A-Fa-f0-9: ]+$`}
	certificate := &resource[certificateState]{what: "certificate", log: log, id: func(c certificateState) string { return c.ID },
		schema: definition("The certificate of a machine that is trusted.", need+"`certificates:trust`. Only certificates entered for a machine count for it from then on. Changing one makes a new one.",
			`resource "`+typeName("certificate")+`" "accounting" {
  host   = "accounting.example.com"
  sha256 = "5E:88:48:98:DA:28:04:71:51:D0:E5:6F:8D:C6:29:27:73:60:3D:0D:6A:AB:BD:D6:2A:11:EF:72:1D:15:42:D8"
}`, map[string]*schema.Attribute{"id": idAttr(),
				"host":   {Type: schema.TypeString, Required: true, ReplaceOnChange: true, Description: "Name or address of the machine, in lower case.", Validators: &schema.Validators{Pattern: `^[a-z0-9._:-]+$`}},
				"port":   {Type: schema.TypeInt64, Optional: true, Computed: true, Default: int64(3389), ReplaceOnChange: true, Description: "TCP port.", Validators: port.Validators},
				"sha256": {Type: schema.TypeString, Required: true, ReplaceOnChange: true, Description: "SHA-256 fingerprint, with or without colons.", Validators: &fixed}}),
		create: func(ctx context.Context, c certificateState, _ string) (certificateState, error) {
			if err := terralink.Allow(ctx, CertificatesTrust); err != nil {
				return c, err
			}
			x, err := s.AddCertificate(ctx, c.Host, int(c.Port), c.SHA256)
			return certificateOf(x, c), err
		},
		read: func(ctx context.Context, id string, p certificateState) (certificateState, error) {
			if err := terralink.Allow(ctx, CertificatesTrust); err != nil {
				return p, err
			}
			x, err := s.Certificate(ctx, id)
			if err == nil && !x.Trusted {
				err = link.NotFound("the certificate is no longer trusted")
			}
			return certificateOf(x, p), err
		},
		delete: func(ctx context.Context, id string) error {
			if err := terralink.Allow(ctx, CertificatesTrust); err != nil {
				return err
			}
			return s.ForgetCertificate(ctx, id)
		},
	}
	certificate.schema.Lifecycle.Update = false
	certificate.update = func(_ context.Context, _ string, c, _ certificateState, _ string) (certificateState, error) {
		return c, nil
	}
	return errors.Join(
		l.Resource("connection", connection.schema, connection), l.Resource("folder", folder.schema, folder), l.Resource("profile", profile.schema, profile),
		l.Resource("credential", credential.schema, credential), l.Resource("certificate", certificate.schema, certificate))
}
