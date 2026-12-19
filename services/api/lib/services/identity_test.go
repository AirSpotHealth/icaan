package services

import "testing"

func TestValidateIdentityProviders(t *testing.T) {
	for _, c := range [][4]string{
		{}, {"https://primary.example", "fixture", "", ""},
		{"https://primary.example", "fixture", "https://legacy.example", "fixture"},
	} {
		if err := ValidateIdentityProviders(c[0], c[1], c[2], c[3]); err != nil {
			t.Fatal("valid configuration rejected", err)
		}
	}
	for _, origin := range []string{"http://legacy.example", "https://user@legacy.example", "https://legacy.example/", "https://legacy.example/auth/v1", "https://legacy.example?key=x", "https://legacy.example#fragment", "https://legacy.example?", "not-an-origin"} {
		if ValidateIdentityProviders("https://primary.example", "fixture", origin, "fixture") == nil {
			t.Fatal("invalid origin accepted")
		}
	}
	for _, c := range [][4]string{
		{"https://primary.example", "", "", ""}, {"", "key", "", ""},
		{"", "", "https://legacy.example", "key"},
		{"https://primary.example", "key", "https://primary.example", "key"},
		{"https://primary.example", "key", "https://legacy.example", ""},
		{"https://primary.example", "key", "", "orphan-key"},
	} {
		if ValidateIdentityProviders(c[0], c[1], c[2], c[3]) == nil {
			t.Fatal("incomplete/ambiguous configuration accepted")
		}
	}
}
