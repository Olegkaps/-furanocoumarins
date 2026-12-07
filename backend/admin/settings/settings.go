package settings

import (
	"fmt"
	"strings"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/cors"
	"github.com/ilyakaznacheev/cleanenv"
	"github.com/redis/go-redis/v9"
	"github.com/redis/go-redis/v9/maintnotifications"
)

// Config holds environment-backed application settings.
type Config struct {
	EnvType        string        `env:"ENV_TYPE" env-default:"PROD"`
	SecretKey      string        `env:"SECRET_KEY"`
	AllowOrigin    string        `env:"ALLOW_ORIGIN" env-default:"http://localhost:5173"`
	PgUser         string        `env:"PG_USER"`
	PgPassword     string        `env:"PG_PASSWORD"`
	PgDb           string        `env:"PG_DB"`
	PgHost         string        `env:"PG_HOST" env-default:"postgres"`
	PgPort         string        `env:"PG_PORT" env-default:"5432"`
	PgSSLMode      string        `env:"PG_SSLMODE" env-default:"disable"`
	RedisAddr      string        `env:"REDIS_ADDR" env-default:"redis:6379"`
	RedisPassword  string        `env:"REDIS_PASSWORD"`
	DomainPref     string        `env:"DOMAIN_PREF"`
	SmtpHost       string        `env:"SMTP_HOST" env-default:"smtp.yandex.ru"`
	SmtpPort       string        `env:"SMTP_PORT" env-default:"587"`
	SmtpTimeout    time.Duration `env:"SMTP_TIMEOUT" env-default:"5s"`
	Mail           string        `env:"MAIL"`
	MailSecret     string        `env:"MAIL_SECRET"`
	S3Endpoint     string        `env:"S3_ENDPOINT"`
	S3AccessKey    string        `env:"S3_ACCESS_KEY_ID"`
	S3SecretKey    string        `env:"S3_SECRET_ACCESS_KEY"`
	S3Bucket       string        `env:"S3_BUCKET"`
	S3Region       string        `env:"S3_REGION" env-default:"us-east-1"`
	S3UsePathStyle bool          `env:"S3_USE_PATH_STYLE" env-default:"true"`
	// S3PublicBaseURL is the public bucket URL used in markdown image links.
	// It must point at a bucket endpoint that allows read access, never at credentials.
	S3PublicBaseURL string        `env:"S3_PUBLIC_BASE_URL"`
	SearchCacheTTL  time.Duration `env:"SEARCH_CACHE_TTL" env-default:"5m"`
	// SavedSearchMaxStorageBytes bounds live saved-search state, including a
	// fixed per-record storage allowance. Expired rows release quota on cleanup.
	SavedSearchMaxStorageBytes int64  `env:"SAVED_SEARCH_MAX_STORAGE_BYTES" env-default:"1073741824"`
	AuthMasterURL              string `env:"AUTH_MASTER_URL" env-default:"http://authd:8080"`
	// Public copy for taxonomy controls is deployed with the backend because
	// workbook classifications and their sources are administrator-configured.
	TaxonomyInfo                    string `env:"TAXONOMY_INFO" env-default:"Taxonomy according to NCBI is given starting with subtribes. Taxonomy of genus and species is given according to original articles, POWO site and Pimenov (the expert in Apiaceae taxonomy) opinion."`
	ClassificationAutocompleteLabel string `env:"CLASSIFICATION_AUTOCOMPLETE_LABEL" env-default:"genus + species"`
	ClassificationAutocompleteHint  string `env:"CLASSIFICATION_AUTOCOMPLETE_HINT" env-default:"Generated from the genus and species columns."`

	// API use requires explicit opt-in; neither credentials nor a model default enable it.
	AliceAPIEnabled bool   `env:"ALICE_API_ENABLED" env-default:"false"`
	AliceAPIKey     string `env:"ALICE_API_KEY"`
	AliceModelURI   string `env:"ALICE_MODEL_URI"`
}

// C is the loaded application configuration.
var C Config

func init() {
	if err := cleanenv.ReadEnv(&C); err != nil {
		panic(fmt.Sprintf("settings: read env: %v", err))
	}
	if err := C.Validate(); err != nil {
		panic(fmt.Sprintf("settings: validate: %v", err))
	}
}

const BackVersion = "v2.0"

var CassandraCollectionSeparators = []rune{' ', '_'}

func (c Config) Validate() error {
	if c.SmtpTimeout <= 0 {
		return fmt.Errorf("SMTP_TIMEOUT must be positive")
	}
	if c.SavedSearchMaxStorageBytes <= 0 {
		return fmt.Errorf("SAVED_SEARCH_MAX_STORAGE_BYTES must be positive")
	}
	return nil
}

func (c Config) SecretKeyBytes() []byte {
	return []byte(c.SecretKey)
}

func (c Config) PostgresDSN() string {
	return fmt.Sprintf(
		"user=%s password=%s dbname=%s host=%s port=%s sslmode=%s",
		c.PgUser,
		c.PgPassword,
		c.PgDb,
		c.PgHost,
		c.PgPort,
		c.PgSSLMode,
	)
}

func (c Config) RedisOptions() *redis.Options {
	return &redis.Options{
		Addr:         c.RedisAddr,
		Password:     c.RedisPassword,
		DB:           0,
		MaxRetries:   5,
		DialTimeout:  10 * time.Second,
		ReadTimeout:  5 * time.Second,
		WriteTimeout: 5 * time.Second,
		MaintNotificationsConfig: &maintnotifications.Config{
			Mode: maintnotifications.ModeDisabled,
		},
	}
}

func (c Config) Cors() cors.Config {
	allowOrigin := strings.TrimSpace(c.AllowOrigin)
	allowCredentials := allowOrigin != "" && allowOrigin != "*"
	return cors.Config{
		AllowHeaders:     "Origin,Content-Type,Accept,Content-Length,Accept-Language,Accept-Encoding,Connection,Access-Control-Allow-Origin,Authorization,X-CSRF-Token,If-None-Match,X-Page-Saved-At,X-Macros-Saved-At,X-Page-Source-Name,X-Page-Source-Saved-At",
		ExposeHeaders:    "ETag,Retry-After,X-Page-Saved-At",
		AllowOrigins:     allowOrigin,
		AllowOriginsFunc: nil,
		AllowCredentials: allowCredentials,
		AllowMethods: strings.Join([]string{
			fiber.MethodGet,
			fiber.MethodPost,
			fiber.MethodHead,
			fiber.MethodPut,
			fiber.MethodDelete,
			fiber.MethodPatch,
		}, ","),
		MaxAge: 3600,
	}
}
