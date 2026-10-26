package metadata

import "strings"

func ChemicalNames(value string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, name := range strings.Split(value, "=") {
		name = strings.Trim(name, " ")
		if name != "" && !seen[name] {
			out = append(out, name)
			seen[name] = true
		}
	}
	return out
}
