#!/usr/bin/env bash
# Load the sample catalogue: a few Designers and Collections across Seasons,
# Categories, Genders and Cities, one Image Collection of every kind, and
# Images of varied aspect ratios whose two Renditions are stored in RustFS at
# their sha256.
#
# It writes only through runway's own schema and storage, so the Catalogue API
# serves it like crawled Images. The placeholder Renditions are SVG, which the
# schema's image_media_type admits and a browser renders in an <img>.
#
# Everything is one transaction that first inserts the `sample` Source, so a
# failed load leaves no row behind and a second run finds the Source and does
# nothing. The objects it uploads are named by their sha256, so a second run
# would overwrite the same bytes.
#
# Settings, all required unless a default is named:
#   DATABASE_URL                  runway's database
#   RUNWAY_S3_ENDPOINT            RustFS, such as http://127.0.0.1:9000
#   RUNWAY_S3_ACCESS_KEY_ID
#   RUNWAY_S3_SECRET_ACCESS_KEY
#   RUNWAY_S3_REGION              default us-east-1
#   RUNWAY_S3_BUCKET              default runway
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must name the runway database}"
: "${RUNWAY_S3_ENDPOINT:?RUNWAY_S3_ENDPOINT must name the S3 service}"
: "${RUNWAY_S3_ACCESS_KEY_ID:?RUNWAY_S3_ACCESS_KEY_ID is required}"
: "${RUNWAY_S3_SECRET_ACCESS_KEY:?RUNWAY_S3_SECRET_ACCESS_KEY is required}"
bucket="${RUNWAY_S3_BUCKET:-runway}"
export AWS_ACCESS_KEY_ID="$RUNWAY_S3_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$RUNWAY_S3_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="${RUNWAY_S3_REGION:-us-east-1}"

if [ "$(psql "$DATABASE_URL" -Atc "SELECT count(*) FROM source WHERE name = 'sample'")" != 0 ]; then
  echo "sample catalogue already loaded" >&2
  exit 0
fi

aws --endpoint-url "$RUNWAY_S3_ENDPOINT" s3api head-bucket --bucket "$bucket" >/dev/null 2>&1 \
  || aws --endpoint-url "$RUNWAY_S3_ENDPOINT" s3 mb "s3://$bucket" >/dev/null

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
file="$work/rendition.svg"

designers=(
  "Aurora Vale"
  "Bastien Roux"
  "Ciel Ito"
  "Delphine Marchetti"
  "Emeka Okafor"
)

# designer|year|term|category|gender|country|city
collections=(
  "0|2026|spring_summer|ready_to_wear|women|France|Paris"
  "0|2025|fall_winter|ready_to_wear|women|France|Paris"
  "1|2026|cruise|haute_couture|women|Italy|Milan"
  "1|2025|spring_summer|swim|men|Brazil|Rio de Janeiro"
  "2|2026|spring_summer|ready_to_wear|men|Japan|Tokyo"
  "2|2024|fall_winter|bridal|women|Japan|Tokyo"
  "3|2026|prefall|ready_to_wear|women|Italy|Milan"
  "4|2025|fall_winter|ready_to_wear|men|Nigeria|Lagos"
)

# collection index|kind; every image_collection_kind appears at least once.
image_collections=(
  "0|runway"
  "0|details"
  "1|runway"
  "1|details"
  "2|atmosphere"
  "3|backstage"
  "4|lookbook"
  "5|runway"
  "6|runway"
  "7|runway"
)

# Full-Rendition sizes, cycled over the Images: landscape, portrait, square.
sizes=("1200 800" "800 1200" "1000 1000" "1600 900" "900 1600")
colours=("#2f4858" "#33658a" "#86bbd8" "#f6ae2d" "#f26419")
images_per_collection=2

# Scale the longest side to 512 px, as runway's thumbnail does.
thumbnail() { # width height -> "width height"
  if [ "$1" -ge "$2" ]; then
    echo "512 $(( ($2 * 512 + $1 / 2) / $1 ))"
  else
    echo "$(( ($1 * 512 + $2 / 2) / $2 )) 512"
  fi
}

# One file upload: $1 the SVG's label, $2 and $3 its size. Stores sha256, size,
# width and height in the sha, size, width and height globals for the SQL.
store_rendition() {
  printf '<svg xmlns="http://www.w3.org/2000/svg" width="%s" height="%s" viewBox="0 0 %s %s"><rect width="%s" height="%s" fill="%s"/><text x="50%%" y="50%%" fill="#ffffff" font-family="sans-serif" font-size="64" text-anchor="middle" dominant-baseline="middle">%s</text></svg>' \
    "$2" "$3" "$2" "$3" "$2" "$3" "$colour" "$1" > "$file"
  sha=$(sha256sum "$file" | cut -d' ' -f1)
  size=$(stat -c%s "$file")
  width=$2
  height=$3
  aws --endpoint-url "$RUNWAY_S3_ENDPOINT" s3 cp "$file" "s3://$bucket/objects/${sha:0:2}/$sha" \
    --content-type image/svg+xml --quiet
}

{
  echo "BEGIN;"
  echo "INSERT INTO source (name) VALUES ('sample') RETURNING id AS source_id \\gset"

  for i in "${!designers[@]}"; do
    echo "INSERT INTO designer (name) VALUES ('${designers[$i]}') RETURNING id AS designer_id \\gset"
    echo "INSERT INTO designer_source_link (designer_id, source_id, name) VALUES (:designer_id, :source_id, '${designers[$i]}');"
    echo "INSERT INTO designer_source_ref (designer_id, source_id, ref) VALUES (:designer_id, :source_id, 'designer-$((i + 1))');"
  done

  for i in "${!collections[@]}"; do
    IFS='|' read -r designer year term category gender country city <<< "${collections[$i]}"
    echo "INSERT INTO collection (designer_id, season_year, season_term, category, gender)"
    echo "  SELECT designer_id, $year, '$term', '$category', '$gender'"
    echo "  FROM designer_source_ref WHERE source_id = :source_id AND ref = 'designer-$((designer + 1))'"
    echo "  RETURNING id AS collection_id \\gset"
    echo "INSERT INTO collection_source_link (collection_id, source_id) VALUES (:collection_id, :source_id);"
    echo "INSERT INTO collection_source_ref (collection_id, source_id, ref) VALUES (:collection_id, :source_id, 'collection-$((i + 1))');"
    echo "INSERT INTO city (country, name) VALUES ('$country', '$city')"
    echo "  ON CONFLICT (country, name) DO UPDATE SET country = EXCLUDED.country"
    echo "  RETURNING id AS city_id \\gset"
    echo "INSERT INTO collection_city (collection_id, city_id) VALUES (:collection_id, :city_id);"
  done

  for i in "${!image_collections[@]}"; do
    IFS='|' read -r collection kind <<< "${image_collections[$i]}"
    ref="image-collection-$((i + 1))"
    echo "INSERT INTO image_collection (source_id, ref, url, collection_id, kind)"
    echo "  SELECT :source_id, '$ref', 'https://sample.invalid/$ref', collection_id, '$kind'"
    echo "  FROM collection_source_ref"
    echo "  WHERE source_id = :source_id AND ref = 'collection-$((collection + 1))'"
    echo "  RETURNING id AS image_collection_id \\gset"
  done

  position=0
  for i in "${!image_collections[@]}"; do
    IFS='|' read -r _ kind <<< "${image_collections[$i]}"
    ref="image-collection-$((i + 1))"
    for n in $(seq 1 "$images_per_collection"); do
      position=$((position + 1))
      image_ref="image-$position"
      colour=${colours[$((position % ${#colours[@]}))]}
      IFS=' ' read -r full_width full_height <<< "${sizes[$((position % ${#sizes[@]}))]}"

      echo "INSERT INTO image (source_id, ref, url, image_collection_ref, position, listed, last_seen_at)"
      echo "  VALUES (:source_id, '$image_ref', 'https://sample.invalid/$image_ref', '$ref', $((n - 1)), true, now())"
      echo "  RETURNING id AS image_id \\gset"

      for rendition in full thumbnail; do
        if [ "$rendition" = full ]; then
          width=$full_width
          height=$full_height
        else
          read -r width height <<< "$(thumbnail "$full_width" "$full_height")"
        fi
        store_rendition "$kind $image_ref $rendition" "$width" "$height"
        echo "INSERT INTO stored_object (sha256, byte_size, width, height, content_type)"
        echo "  VALUES (decode('$sha', 'hex'), $size, $width, $height, 'image/svg+xml')"
        echo "  ON CONFLICT (sha256) DO NOTHING;"
        echo "INSERT INTO rendition (image_id, kind, sha256)"
        echo "  VALUES (:image_id, '$rendition', decode('$sha', 'hex'));"
      done
    done
  done

  echo "COMMIT;"
} > "$work/load.sql"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$work/load.sql"
