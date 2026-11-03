import React from "react";
import { Link as RouterLink } from "react-router-dom";
import { ArrowUpRightFromSquare, Copy } from "@gravity-ui/icons";
import { TruncatedText } from "../shared/ui/TruncatedText";
import { CitationRefList } from "../shared/ui/CitationPopover";
import { safeMetadataLink } from "../shared/metadataType";
import "../shared/ui/CitationPopover.css";

async function copyTextToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.error("Copy error: ", err);
    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.style.position = "fixed";
    textArea.style.left = "-999999px";
    textArea.style.top = "-999999px";
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    try {
      document.execCommand("copy");
    } catch (fallbackErr) {
      console.error("Copy fallback error: ", fallbackErr);
    }
    document.body.removeChild(textArea);
  }
}

function SmilesMetaBlock({ value }: { value: string }) {
  const canvasId = `smiles_${generateRandomString(8)}`;
  return (
    <div
      style={{
        position: "relative",
        display: "inline-block",
        maxWidth: 320,
      }}
    >
      <button
        type="button"
        title="Copy SMILES"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void copyTextToClipboard(value);
        }}
        onMouseDown={(e) => {
          e.stopPropagation();
        }}
        className="btn"
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          zIndex: 1,
          padding: "4px 8px",
          fontSize: "11px",
        }}
      >
        <Copy width={14} height={14} />
        copy smiles
      </button>
      <canvas id={canvasId} className="smiles" data-smiles={value}>
        {value}
      </canvas>
    </div>
  );
}

function generateRandomString(length: number): string {
  let result = '';
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < length; i++) {
      result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
}

let ignore_link_prefixes = ["fuco", "NoIPNI", "NoKew"];

function MetadataLink({ href, children }: { href: string; children: React.ReactNode }) {
  const url = href.startsWith("https://") ? new URL(href) : null;
  const internal = !url || (typeof window !== "undefined" && url.origin === window.location.origin);
  if (internal) {
    return <RouterLink className="meta-link" to={url ? `${url.pathname}${url.search}${url.hash}` : href}>{children}</RouterLink>;
  }
  return <a className="meta-link" href={href} target="_blank" rel="noopener noreferrer">{children}<ArrowUpRightFromSquare className="meta-link__icon" width={14} height={14} aria-hidden /></a>;
}

class Link {
  id: string;
  text: string;

  constructor(id: string, text: string) {
    this.id = id;
    this.text = text;
  }
}

class DataMeta {
  type: string
  name: string
  show_name: string
  description: string
  additional_data: string
  is_ignore: boolean
  is_grouping: boolean
  is_chemical: boolean
  is_specie: boolean
  is_set: boolean
  is_list_name: boolean
  classification_level: number | null
  classification_tag: string | null
  show_on_chemical_page: boolean
  show_on_species_page: boolean
  is_primary: boolean
  is_key_column: boolean
  is_hidden: boolean
  entity_kind: "chemical" | "specie" | ""

  constructor(
    type: string,
    name: string,
    show_name: string,
    description: string,
    data: string,
    group_type: string,
    options: { isSet?: boolean; isListName?: boolean; classificationLevel?: number | null; classificationTag?: string | null; showOnChemicalPage?: boolean; showOnSpeciesPage?: boolean; isPrimary?: boolean; isKeyColumn?: boolean; hidden?: boolean; entityKind?: "chemical" | "specie" | "" } = {},
  ) {
    // TO DO: validate type
    this.type = type
    this.name = name
    this.show_name = show_name
    this.description = description
    this.additional_data = data
    this.is_ignore = group_type == "ignore"
    this.is_chemical = group_type == "chemical"
    this.is_specie = group_type == "specie"
    this.is_grouping = this.is_chemical || this.is_specie
    this.is_set = options.isSet ?? false
    this.is_list_name = options.isListName ?? false
    this.classification_level = options.classificationLevel ?? null
    this.classification_tag = options.classificationTag ?? null
    this.show_on_chemical_page = options.showOnChemicalPage ?? false
    this.show_on_species_page = options.showOnSpeciesPage ?? false
    this.is_primary = options.isPrimary ?? false
    this.is_key_column = options.isKeyColumn ?? false
    this.is_hidden = options.hidden ?? false
    this.entity_kind = options.entityKind ?? ""
  }

  render(value: string | undefined) { // rewrite to classes
    if (value === undefined) {
      value = ""
    }
    if (this.type == "") {
      return this.render_default(value)
    } else if (this.type === "link") {
      return this.render_link(value)
    } else if (this.type === "clas") {
      return this.render_cls(value)
    } else if (this.type === "smiles") {
      return this.render_smiles(value)
    } else if (this.type === "reference") {
      return this.render_reference(value)
    } else {
      return <>
        <p>Not Found</p>{/* // TO FIX */}
      </>
    }
  }

  render_default(value: string, max_length: number = 30, extra_item: React.ReactNode = <></>) {
    return <p><TruncatedText text={value} maxLength={max_length}/>{extra_item}</p>}

  renderSetItem(value: string) {
    if (this.type === "link") return this.render_link(value, true);
    if (this.type === "reference") return this.render_reference(value);
    return value;
  }

  render_link(value: string, fullValue = false) {
    if (value.replaceAll(" ", "") === "") {
      return <></>
    }

    for(const pref of ignore_link_prefixes) {
      if (value.startsWith(pref)) {
        return fullValue ? value : this.render_default(value, 70)
      }
    }

    let links: Array<Link> = [];
    (fullValue ? [value] : value.split(", ")).forEach((val: string) => {
      let text_val = val

      if (val.includes(": ")) {
        let splitted_arr = val.split(": ")
        text_val = splitted_arr[0]
        val = splitted_arr[1]
      }

      links.push(new Link(val, text_val))
    })

    return (
      <span className="meta-link-list">
        {links.map((link, i) => {
          const href = safeMetadataLink(this.additional_data, link.id);
          return (
            <React.Fragment key={`${link.id}-${i}`}>
              {i > 0 && <span>, </span>}
              {href ? (
                <span className="meta-link-list__item"><MetadataLink href={href}>
                    <span className="meta-link__text">{!fullValue && link.text.length > 70 ? `${link.text.slice(0, 70)}…` : link.text}</span></MetadataLink>
                  {!fullValue && link.text.length > 70 && <TruncatedText text={link.text} maxLength={70} controlOnly />}
                </span>
              ) : (
                <span className="meta-link__text">
                  {fullValue ? link.text : <TruncatedText text={link.text} maxLength={70} />}
                </span>
              )}
            </React.Fragment>
          );
        })}
      </span>
    );
  }

  render_cls(value: string) {
    return this.render_default(value) // TO DO
  }

  render_smiles(value: string) {
    return <SmilesMetaBlock value={value} />;
  }

  render_reference(value: string) {
    if (!value.trim()) {
      return <></>;
    }
    return <CitationRefList value={value} />;
  }
}


export default DataMeta;
