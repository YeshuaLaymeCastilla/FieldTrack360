"""Build the local map from OpenStreetMap XML or Overpass JSON exports."""
import argparse
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

PLACE_TAGS = ("amenity", "tourism", "leisure", "shop", "place", "historic", "office", "healthcare")


def xml_elements(source):
    root = ET.parse(source).getroot()
    if root.tag != "osm":
        raise ValueError(f"{source} no es un extracto OpenStreetMap.")
    nodes = {node.attrib["id"]: (float(node.attrib["lat"]), float(node.attrib["lon"]))
             for node in root.iterfind("node")}
    for item in root:
        if item.tag not in ("node", "way"):
            continue
        tags = {tag.attrib["k"]: tag.attrib["v"] for tag in item.iterfind("tag")}
        if not tags.get("name"):
            continue
        element = {"id": int(item.attrib["id"]), "type": item.tag, "tags": tags}
        if item.tag == "node":
            element["lat"], element["lon"] = nodes[item.attrib["id"]]
        else:
            coordinates = [nodes[nd.attrib["ref"]] for nd in item.iterfind("nd") if nd.attrib["ref"] in nodes]
            element["geometry"] = [{"lat": lat, "lon": lon} for lat, lon in coordinates]
        yield element


def map_records(sources):
    ways = {}
    places = {}
    for source in sources:
        elements = (xml_elements(source) if source.suffix.lower() == ".osm"
                    else json.loads(source.read_text(encoding="utf-8-sig"))["elements"])
        for item in elements:
            tags = item.get("tags", {})
            name = tags.get("name")
            if not name:
                continue
            coordinates = [(round(p["lat"], 6), round(p["lon"], 6)) for p in item.get("geometry", [])]
            key = item["type"], item["id"]
            if tags.get("highway") and len(coordinates) >= 2:
                existing = ways.get(key)
                if not existing or len(existing[1]) < len(coordinates):
                    ways[key] = [name, coordinates]
            if not any(tags.get(tag) for tag in PLACE_TAGS):
                continue
            if item["type"] == "node":
                center = item
            elif item.get("center"):
                center = item["center"]
            elif coordinates:
                center = {"lat": sum(p[0] for p in coordinates) / len(coordinates),
                          "lon": sum(p[1] for p in coordinates) / len(coordinates)}
            else:
                continue
            places[key] = [name, round(center["lat"], 6), round(center["lon"], 6)]
    return ways, places


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extracts", nargs="+", type=Path)
    parser.add_argument("--zone", default="arequipa", help="Identificador del paquete, por ejemplo tacna")
    args = parser.parse_args()
    if not re.fullmatch("[a-z0-9-]+", args.zone):
        parser.error("Usa letras minúsculas, dígitos o guiones en el identificador.")
    ways, places = map_records(args.extracts)
    if not ways:
        parser.error("Incluye al menos un extracto de calles con geometría.")
    folder = Path(__file__).resolve().parents[1] / "frontend" / "map"
    folder.mkdir(parents=True, exist_ok=True)
    for name, records in ((f"{args.zone}-roads", ways), (f"{args.zone}-places", places)):
        path = folder / f"{name}.json"
        path.write_text(json.dumps(list(records.values()), ensure_ascii=False, separators=(",", ":")),
                        encoding="utf-8")
    print(f"{len(ways)} tramos y {len(places)} lugares instalados.")


if __name__ == "__main__":
    main()
