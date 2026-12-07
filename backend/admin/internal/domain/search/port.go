package search

import (
	"admin/internal/pkg/metadata"
	"time"

	"github.com/gofiber/fiber/v2"
)

// ColumnMeta describes a table column exposed to clients.
type ColumnMeta struct {
	Column             string                   `json:"column" example:"species"`
	Name               string                   `json:"name" example:"Species"`
	DataType           string                   `json:"data_type" example:"text"`
	PrimaryKey         bool                     `json:"primary_key,omitempty"`
	Domain             string                   `json:"domain,omitempty"`
	Reference          bool                     `json:"reference,omitempty"`
	FactComment        bool                     `json:"fact_comment,omitempty"`
	Smiles             bool                     `json:"smiles,omitempty"`
	ListName           bool                     `json:"list_name,omitempty"`
	Classification     *metadata.Classification `json:"classification,omitempty"`
	LinkTemplate       string                   `json:"link_template,omitempty"`
	DefaultColumn      string                   `json:"default_column,omitempty"`
	Description        string                   `json:"description" example:"Plant species name"`
	EntityCountKey     string                   `json:"entity_count_key,omitempty" example:"species"`
	Search             metadata.Presentation    `json:"search"`
	ShowInResults      metadata.Presentation    `json:"show_in_results"`
	ShowOnChemicalPage metadata.Presentation    `json:"show_on_chemical_page"`
	ShowOnSpeciesPage  metadata.Presentation    `json:"show_on_species_page"`
	Hidden             bool                     `json:"hidden"`
}

// TableVersion identifies the currently active table for cache keys.
type TableVersion struct {
	Timestamp       time.Time
	Version         string
	TableData       string
	MetadataVersion int64
}

func (v TableVersion) Equal(other TableVersion) bool {
	return v.Timestamp.Equal(other.Timestamp) && v.Version == other.Version && v.TableData == other.TableData && v.MetadataVersion == other.MetadataVersion
}

// MetadataResponse is the result of /metadata.
type MetadataResponse struct {
	Metadata               []ColumnMeta                              `json:"metadata"`
	ColumnGroups           []metadata.ColumnGroup                    `json:"column_groups,omitempty"`
	GeneratedSearchColumns *[]metadata.ResolvedGeneratedSearchColumn `json:"generated_search_columns,omitempty"`
	TableTimestamp         time.Time                                 `json:"timestamp"`
	MetadataVersion        int64                                     `json:"metadata_version"`
	TableVersion           TableVersion                              `json:"-"`
}

// ChemicalAlternatives contains global observed siblings for an empty search.
// Exact chemical text = and chemical-name CONTAINS predicates are eligible;
// compact projections omit this hint.
type ChemicalAlternatives struct {
	PrimaryColumn string                      `json:"primary_column"`
	PlanarColumn  string                      `json:"planar_column"`
	Columns       []ColumnMeta                `json:"columns"`
	Families      []ChemicalAlternativeFamily `json:"families"`
}

type ChemicalAlternativeFamily struct {
	PlanarID       string           `json:"planar_id"`
	Representative map[string]any   `json:"representative,omitempty"`
	MatchedIDs     []string         `json:"matched_ids"`
	Items          []map[string]any `json:"items"`
}

// SearchResponse is the result of /search.
type SearchResponse struct {
	ChemicalAlternatives *ChemicalAlternatives  `json:"chemical_alternatives,omitempty"`
	ColumnAlternatives   []ColumnAlternative    `json:"column_alternatives,omitempty"`
	TableVersion         TableVersion           `json:"-"`
	Metadata             []ColumnMeta           `json:"metadata"`
	Data                 []map[string]any       `json:"data"`
	TableTimestamp       time.Time              `json:"timestamp"`
	Truncated            *bool                  `json:"truncated,omitempty"`
	EntityGroups         map[string]EntityGroup `json:"entity_groups,omitempty"`
}

type ColumnAlternative struct {
	Group string `json:"group"`
	From  string `json:"from"`
	To    string `json:"to"`
	Query string `json:"query"`
}

// EntityGroup contains canonical, unjoined source rows for the count identities
// present in a search result. Item keys remain the original source columns.
type EntityGroup struct {
	PrimaryColumn string           `json:"primary_column"`
	CountColumn   string           `json:"count_column"`
	Columns       []ColumnMeta     `json:"columns"`
	Items         []map[string]any `json:"items"`
}

// Reader loads search and metadata data from persistence.
type Reader interface {
	ActiveTableVersion(c *fiber.Ctx) (TableVersion, error)
	FetchMetadata(c *fiber.Ctx) (*MetadataResponse, error)
	FetchSearchData(c *fiber.Ctx, version TableVersion, query, selectClause string) ([]map[string]any, error)
}

// ActiveVersionRegistry checks availability of the authoritative active version.
type ActiveVersionRegistry interface {
	RefreshActiveVersion(c *fiber.Ctx) error
}
