# The address of your ViewPort. "terraform init" fetches the definitions once and
# keeps them in .terralink.cache, which you commit.
link "viewport" {
  source = "http://127.0.0.1:8090/terralink/v1/links/viewport/schema"
}
