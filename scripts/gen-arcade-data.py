#!/usr/bin/env python3
"""Generate Arcade daily-game data (run manually; outputs are committed).

Sources: PokeAPI (species/types/moves/abilities/items/berries/natures/regions),
TCGdex GraphQL (card pool with rarity + images), dwyl/english-words (Wordle
guess dictionary). Outputs:
  data/wordle.json       {answers: [[word, gen], ...] unique 5-letter
                          Pokemon-lore words (gen 0 = timeless lore, so any
                          gen selection still has 365+ daily answers;
                          1-9 = that generation), guesses: space-joined
                          valid 5-letter guesses}
  data/arcade-data.json  {epoch, species: [[name, [types]], ...] x1025,
                          cards: [[id, name, species, image, setId, price], ...]
                          1460+ distinct cards (365 each for shard/blur/
                          silhouette/zoom), evolutions: [[chain...], ...]}
Deterministic: seeded shuffles, so re-running produces the same schedules
(modulo upstream data changes).
"""
import concurrent.futures
import json
import random
import re
import urllib.request

ROOT = __file__.rsplit("/scripts/", 1)[0]
EPOCH = "2026-12-23"


def get(url):
    import time
    last = None
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": "ppo-arcade-gen", "Accept-Encoding": "identity"})
            return json.load(urllib.request.urlopen(req, timeout=60))
        except Exception as e:
            last = e
            time.sleep(0.5 + attempt * 0.7)
    raise last


def post(url, payload):
    import time
    last = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                         headers={"Content-Type": "application/json",
                                                  "Accept-Encoding": "identity",
                                                  "User-Agent": "ppo-arcade-gen"})
            return json.load(urllib.request.urlopen(req, timeout=60))
        except Exception as e:
            last = e
            time.sleep(1 + attempt)
    raise last


# ---------------------------------------------------------------- species
PRETTY = {
    "nidoran-f": "Nidoran♀", "nidoran-m": "Nidoran♂", "mr-mime": "Mr. Mime",
    "mime-jr": "Mime Jr.", "mr-rime": "Mr. Rime", "farfetchd": "Farfetch'd",
    "sirfetchd": "Sirfetch'd", "ho-oh": "Ho-Oh", "porygon-z": "Porygon-Z",
    "type-null": "Type: Null", "jangmo-o": "Jangmo-o", "hakamo-o": "Hakamo-o",
    "kommo-o": "Kommo-o", "tapu-koko": "Tapu Koko", "tapu-lele": "Tapu Lele",
    "tapu-bulu": "Tapu Bulu", "tapu-fini": "Tapu Fini",
    "flabebe": "Flabébé", "wo-chien": "Wo-Chien", "chien-pao": "Chien-Pao",
    "ting-lu": "Ting-Lu", "chi-yu": "Chi-Yu",
}


def pretty(slug):
    if slug in PRETTY:
        return PRETTY[slug]
    return " ".join(w.capitalize() for w in slug.split("-"))


def fetch_species():
    raw = get("https://pokeapi.co/api/v2/pokemon-species?limit=1025")["results"]
    slugs = [r["name"] for r in raw]
    types = {}
    for t in ["normal", "fire", "water", "electric", "grass", "ice", "fighting",
              "poison", "ground", "flying", "psychic", "bug", "rock", "ghost",
              "dragon", "dark", "steel", "fairy"]:
        d = get(f"https://pokeapi.co/api/v2/type/{t}")
        for p in d["pokemon"]:
            pid = int(p["pokemon"]["url"].rstrip("/").split("/")[-1])
            if pid <= 1025:
                types.setdefault(pid, []).append(t)
    species = [[pretty(s), types.get(i + 1, [])] for i, s in enumerate(slugs)]
    return slugs, species


# ---------------------------------------------------------------- wordle
# Hand-curated Pokemon-lore 5-letter words (trainers, places, concepts, TCG,
# items, anatomy, habitats). API categories (moves/abilities/berries/...)
# and 5-letter species names are merged in below.
LORE = """BADGE ELITE RIVAL COACH JUDGE CROWD CHEER MATCH ARENA TROPHY MEDAL CROWN TITLE
LEVEL STAGE FORME AURA BOND CLONE FOSSIL LEGEND MYTHIC ULTRA BEAST SHINY ALPHA NOBLE
TITAN RAID WILD DREAM COMET STORM FLAME EMBER BLAZE FROST QUAKE MAGMA SMOKE BREEZE
PULSE BLAST BURST SHOCK SPARK CHARGE STATIC MAGNET POLAR NORTH SOUTH ATLAS GUIDE
GREAT TIMER QUICK FRIEND SPORT SAFARI SUPER HYPER CANDY MINT PATCH SCOPE GUARD FLUTE
BAIT LURE NUGGET PEARL HONEY NECTAR MOCHI RAMEN CURRY SPICE SUGAR FLOUR SALAD PIZZA
DONUT STONE OVAL HARDY SANDY LIGHT CLAY AMBER QUARTZ AGATE CORAL IVORY EBONY COPPER
BRONZE STEEL PRISM VAULT PROMO STAMP PULLS CHASE WHIFF BREAK PRIME TEMPO PATH PEAK
BENCH PRIZE DECK HAND BOX TIN CASE SLAB MINTY GLOSS MATTE FOILY DELTA RAPID FUSION
SINGLE STRIKE OWNED BROCK MISTY ERIKA LANCE BRUNO GREEN LEAFY GOLDY SILVER CRYSTAL
RUBY DAWN MAY BARRY HILDA NATE ROSA CALEM ELIO HOP MARNIE BEDE LEON SONIA NESSA
MILO KABU BEA OPAL PIERS ARVEN PENNY IONO LARRY RYME TULIP POPPY GEETA RIKA MELA
ERI ASH GARY TRACEY IRIS CILAN CHLOE LIKO ROY DOT JAMES BUTCH MONDO ROUTE TOWER
MANSION CASINO DOJO LEAGUE CENTER MART SHOP LAB MUSEUM HARBOR BRIDGE LAKE POND RIVER
OCEAN BEACH ISLAND MOUNT VALLEY DESERT RUINS TEMPLE SHRINE CASTLE PALACE VILLA TOWN
CITY GROVE WOODS JUNGLE FOREST MEADOW FIELD PLAIN OASIS DUNE CLIFF CANYON GORGE
RAVINE BASIN SUMMIT RIDGE SLOPE CREST ALPINE TUNDRA TAIGA STEPPE BIOME NEST DEN
BURROW ROOST PERCH WEB COCOON SHELL SCALE FEATHER WING BEAK CLAW FANG HORN TAIL PAW
HOOF FIN GILL MANE SPIKE STING VENOM TOXIN ACID SLIME GOO MUD SAND DUST ASH SOOT
BOLT WAVE RAY GLOW SHINE FLASH GLARE STARE GAZE ROAR HOWL CRY SONG CHANT DANCE SWAY
SPIN TWIRL LEAP DASH RUSH SLAM BASH KICK PUNCH CHOP CUT BITE LICK PECK DRILL DIG
DIVE SURF SWIM FLY GLIDE SOAR HOVER FLOAT DRIFT SINK RISE FALL DROP ROLL CURL HIDE
SEEK SNEAK STALK LUNGE BLOCK DODGE PARRY SHIELD ARMOR WALL SCREEN VEIL MIST HAZE
SMOG RAIN SNOW HAIL SUNNY CLEAR CLOUD FOGGY WINDY HUMID ARID BALMY MILD COOL WARM
HOT COLD DRY WET DAMP MOIST SOGGY MUDDY DUSTY ROCKY MOSSY IVY FERN MOSS VINE ROOT
STEM BUD BLOOM PETAL SEED SPORE POLLEN SAP RESIN BARK WOOD LOG TWIG TRUNK STUMP
HATCH BREED RANCH FARM PASTURE HABITAT EGG DAYCARE NURSERY CONTEST APPEAL JUDGE
COOL TOUGH SMART CUTE BEAUTY RIBBON MEDAL CROWN SASH SCARF BAND BOW TIE HAT CAP
WIG MASK COSTUME OUTFIT DRESS SUIT BOOTS GLOVES BELT BAG PACK POUCH WALLET PURSE
MAP COMPASS RADAR SONAR LASER BEAM CANNON BLASTER ROCKET JET PLANE BOAT SHIP TRAIN
BIKE CAR TRUCK BUS TAXI FERRY SUBWAY TRAM CABLE LIFT GONDOLA BALLOON KITE GLIDER
WINGS HEADS URBAN PLANT BLACK BROWN GREEN WHITE SWORD PEARL OTHER MULCH KANTO JOHTO
HOENN UNOVA KALOS ALOLA GALAR HISUI GHOST WATER GRASS FAIRY TRAINER GYM LEADER CHAMP
MASTER BALL POKEDEX DEX ENTRY HABITAT HEIGHT WEIGHT GENDER MALE FEMALE BABY BASIC
STAGE EVOLVE MEGA GMAX DYNAMAX TERA CRYSTAL AURA BOND SYNC FUSION SPLIT MERGE
ANCIENT FUTURE PAST TIME SPACE VOID NIGHTMARE MOON SUN STAR METEOR ECLIPSE AURORA
RAINBOW THUNDER LIGHTNING WAVE TIDE INFERNO BLIZZARD LAVA ASHES FOG WIND GUST
CYCLONE TORNADO VORTEX AMP WATT EAST WEST
""".split()


# Extra timeless (gen 0) lore, added so the gen-0 pool alone clears 365:
# any single-gen selection (gen 0 + that gen) then has 365+ daily answers.
# Terrain/habitats, weather/sky, anatomy, battle actions, TCG/collecting,
# items, colours/materials, food, plants, anime/trainer classes, creatures
# Pokemon are based on, and franchise concepts. All exactly 5 letters.
LORE_EXTRA = """
ABYSS ALTAR ATOLL BROOK CANAL CHASM COAST DUNES GLADE HAVEN INLET LEDGE
LODGE MANOR MARSH PLAZA SHOAL SHORE SWAMP TIDES TRAIL
ASHEN CHILL FIERY FLARE LUNAR NIGHT ORBIT OZONE RAINY SLEET SNOWY SOLAR
STEAM TIDAL
BELLY BONES CHEEK CLAWS FANGS GILLS HEART HORNS SKULL SNOUT SPOTS TALON
TEETH TUSKS
BRAWL CATCH CLASH CRASH EVADE FAINT FIGHT GLEAM SCOUT SLEEP SLIDE SPEED
SPRAY STEAL SWEEP THROW TRACK TRADE
ALBUM CARDS COINS DECKS GRADE GRAIL HOBBY PRICE PRINT SHELF STACK
ACORN BALLS BATON BELLS BERRY BRUSH CHAIN HERBS PHOTO PLATE PLUSH RAZOR
RUNES SEEDS SHARD SHOES SPOON TONIC TOOTH TORCH
AZURE BLOND CREAM LILAC OLIVE PEACH RUSTY SLATE TOPAZ
CHILI FRUIT JELLY JUICE LEMON MANGO MAPLE SUSHI SWEET SYRUP TOAST
CEDAR FLORA FUNGI HOLLY LOTUS SPRIG THORN
ANIME BUDDY ELDER GRUNT HIKER NINJA QUEEN RIDER TUTOR
COBRA EAGLE OTTER PANDA SHARK SNAKE TAPIR TIGER WHALE
BOOST COMBO DEITY EVENT LUCKY MAGIC MIGHT PARTY POWER QUEST RELIC SQUAD
TOTEM TRIAL TRIBE TRUTH UNITE VALOR WORLD WRATH
""".split()

# Generation tags: species by dex range, regions and known trainers by debut
# gen; everything else (moves/abilities/items/berries/natures/types and the
# curated lore above) is timeless gen 0. Non-5-letter names are listed for
# completeness and simply never match an answer word.
DEX_GEN = [(151, 1), (251, 2), (386, 3), (493, 4), (649, 5), (721, 6),
           (809, 7), (905, 8), (1025, 9)]
REGION_GEN = {"KANTO": 1, "JOHTO": 2, "HOENN": 3, "SINNOH": 4, "UNOVA": 5,
              "KALOS": 6, "ALOLA": 7, "GALAR": 8, "HISUI": 8, "PALDEA": 9}
TRAINER_GEN = {}
for _gen, _names in [
        (1, "ASH GARY BROCK MISTY ERIKA LANCE BRUNO GREEN JAMES MONDO"),
        (2, "GOLDY SILVER BUTCH TRACEY"),
        (3, "MAY"),
        (4, "DAWN BARRY"),
        (5, "HILDA NATE ROSA IRIS CILAN"),
        (6, "CALEM SERENA CLEMONT"),
        (7, "ELIO LIKO"),
        (8, "HOP MARNIE BEDE LEON SONIA NESSA MILO KABU BEA OPAL PIERS CHLOE"),
        (9, "ARVEN PENNY IONO LARRY RYME TULIP POPPY GEETA RIKA MELA ERI")]:
    for _name in _names.split():
        TRAINER_GEN[_name] = _gen


def gen_of(word, species_gen):
    if word in species_gen:
        return species_gen[word]
    if word in REGION_GEN:
        return REGION_GEN[word]
    return TRAINER_GEN.get(word, 0)


def fetch_wordle(slugs):
    species_gen = {}
    for i, s in enumerate(slugs, 1):
        if re.fullmatch(r"[a-z]{5}", s):
            species_gen[s.upper()] = next(g for hi, g in DEX_GEN if i <= hi)
    words = {w for w in LORE if re.fullmatch(r"[A-Z]{5}", w)}
    words |= set(species_gen)
    for ep in ["move", "ability", "item", "berry", "nature", "region", "type"]:
        d = get(f"https://pokeapi.co/api/v2/{ep}?limit=2500")
        for r in d["results"]:
            if re.fullmatch(r"[a-z]{5}", r["name"]):
                words.add(r["name"].upper())
    # berries are lore but obscure; keep them, they are real answers.
    # Base pool keeps its original seeded order; the timeless extra lore is
    # appended in its own seeded order so existing daily answers don't move.
    base = sorted(words)
    random.Random(20261223).shuffle(base)
    extra = sorted({w for w in LORE_EXTRA if re.fullmatch(r"[A-Z]{5}", w)}
                   - words)
    random.Random(20261224).shuffle(extra)
    answers = [[w, gen_of(w, species_gen)] for w in base + extra]
    assert len({w for w, _ in answers}) == len(answers), "duplicate answers"
    gen0 = sum(1 for _, g in answers if g == 0)
    assert gen0 >= 365, f"only {gen0} timeless (gen 0) answers"
    for gen in range(1, 10):
        pool = gen0 + sum(1 for _, g in answers if g == gen)
        assert pool >= 365, f"gen {gen} pool only {pool}"
    # guess dictionary: english words + all lore/species 5-letter terms
    req = urllib.request.Request(
        "https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt",
        headers={"User-Agent": "ppo-arcade-gen"})
    text = urllib.request.urlopen(req, timeout=60).read().decode()
    guesses = {w.upper() for w in text.split() if re.fullmatch(r"[a-z]{5}", w)}
    guesses |= {w for w, _ in answers} | words
    return {"answers": answers, "guesses": " ".join(sorted(guesses))}


# ---------------------------------------------------------------- cards
RARITY_RANK = [
    ("special illustration", 100), ("hyper", 98), ("illustration", 96),
    ("ultra", 94), ("secret", 92), ("rainbow", 90), ("shiny", 88),
    ("radiant", 86), ("amazing", 84), ("rare holo", 80), ("holo", 78),
    ("double rare", 76), ("rare", 70), ("promo", 65), ("uncommon", 40),
    ("common", 20),
]


def rarity_rank(r):
    r = (r or "").lower()
    for k, v in RARITY_RANK:
        if k in r:
            return v
    return 50


STRIP = re.compile(
    r"\b(ex|EX|GX|V|VMAX|VSTAR|V-UNION|BREAK|Prime|LV\.X|Mega|M|"
    r"Alolan|Galarian|Hisuian|Paldean|Dark|Light|Shining|Radiant|Origin Forme|"
    r"Altered Forme|Sky Forme|Land Forme|Therian Forme|Incarnate Forme|"
    r"Rapid Strike|Single Strike|Fusion Strike|Team Magma's|Team Aqua's|"
    r"Rocket's|Erika's|Misty's|Brock's|Blaine's|Giovanni's|Lt\. Surge's|"
    r"Koga's|Sabrina's|Janine's|Falkner's|Bugsy's|Whitney's|Morty's|"
    r"Chuck's|Jasmine's|Pryce's|Clair's|Ash's|Red's|Blue's|"
    r"δ|Star|☆|◇|Prism Star)\b", re.I)


def species_of(card_name, species_names):
    """Map a card name to a species display name, or None."""
    name = card_name.strip()
    if name in species_names:
        return name
    cleaned = STRIP.sub("", name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" -")
    # possessives / owner prefixes left over
    cleaned = re.sub(r"^\S+'s\s+", "", cleaned)
    if cleaned in species_names:
        return cleaned
    # longest species name contained in the card name
    best = None
    for s in species_names:
        if s in name and (best is None or len(s) > len(best)):
            best = s
    return best


POPULAR = set("""Pikachu Charizard Blastoise Venusaur Gengar Dragonite Mewtwo Mew Eevee Snorlax
Lucario Greninja Gardevoir Umbreon Espeon Sylveon Rayquaza Lugia Ho-Oh Celebi Jirachi
Darkrai Giratina Dialga Palkia Arceus Zoroark Volcarona Aegislash Mimikyu Rowlet Litten
Popplio Grookey Scorbunny Sobble Sprigatito Fuecoco Quaxly Bulbasaur Charmander Squirtle
Chikorita Cyndaquil Totodile Treecko Torchic Mudkip Turtwig Chimchar Piplup Snivy Tepig
Oshawott Chespin Fennekin Froakie Gyarados Alakazam Machamp Arcanine Lapras Ditto
Articuno Zapdos Moltres Dragonair Dratini Aerodactyl Kabutops Omastar Tyranitar Ampharos
Heracross Scizor Kingdra Blissey Sceptile Blaziken Swampert Metagross Salamence Milotic
Absol Flygon Aggron Torterra Infernape Empoleon Luxray Garchomp Electivire Magmortar
Rhyperior Togekiss Leafeon Glaceon Gallade Dusknoir Froslass Serperior Emboar Samurott
Excadrill Krookodile Zoroark Haxorus Hydreigon Volcarona Chesnaught Delphox Greninja
Talonflame Aegislash Goodra Noivern Decidueye Incineroar Primarina Lycanroc Toxapex
Salazzle Bewear Tsareena Golisopod Kommo-o Rillaboom Cinderace Inteleon Corviknight
Toxtricity Hatterene Grimmsnarl Dragapult Meowscarada Skeledirge Quaquaval Pawmot
Arboliva Garganacl Armarouge Ceruledge Bellibolt Kilowattrel Tinkaton Baxcalibur
Gholdengo Koraidon Miraidon Ogerpon Terapagos Pecharunt""".split())


def fetch_set_cards(set_id):
    """REST set list (fast): id/name/localId/image, no rarity — ranking is
    by chase card, popular species, and chase-y name suffixes instead."""
    try:
        d = get(f"https://api.tcgdex.net/v2/en/sets/{set_id}")
        return d.get("cards") or []
    except Exception as e:
        print("set fetch failed", set_id, e)
        return []


def fetch_price(card_id):
    try:
        d = get(f"https://api.tcgdex.net/v2/en/cards/{card_id}")
        best = None
        for v in d.get("variants_detailed") or []:
            tp = (v.get("pricing") or {}).get("tcgplayer") or {}
            for k, x in tp.items():
                if isinstance(x, dict) and x.get("marketPrice"):
                    if best is None or x["marketPrice"] > best:
                        best = x["marketPrice"]
        return round(best, 2) if best else None
    except Exception:
        return None


def fetch_cards(species_names):
    sets = json.load(open(f"{ROOT}/data/sets.json"))
    sets = [s for s in sets if s["id"] != "promovault" and s.get("serie") != "tcgp"]
    fallbacks = {}
    try:
        fallbacks = json.load(open(f"{ROOT}/data/image-fallbacks.json"))
    except Exception:
        pass
    per_set = {}
    with concurrent.futures.ThreadPoolExecutor(24) as ex:
        for s, cards in zip(sets, ex.map(lambda s: fetch_set_cards(s["id"]), sets)):
            chase_id = (s.get("chase") or {}).get("id")
            pool = []
            for c in cards:
                img = c.get("image") or fallbacks.get(c["id"])
                if not img:
                    continue
                sp = species_of(c["name"], species_names)
                if not sp:
                    continue
                rank = 0
                if c["id"] == chase_id:
                    rank += 1000
                if sp in POPULAR:
                    rank += 100
                if re.search(r"\b(ex|EX|GX|VMAX|VSTAR|V)\b", c["name"]):
                    rank += 40
                try:
                    num = int(re.sub(r"\D", "", str(c.get("localId") or "0")) or 0)
                except ValueError:
                    num = 0
                rank += min(num, 300) / 10  # higher numbers = rarer in modern sets
                pool.append((rank, c, img, sp))
            pool.sort(key=lambda x: -x[0])
            per_set[s["id"]] = pool
    # round-robin across sets (newest/oldest interleaved) taking top cards
    # first, so the pool spans every era and stays recognizable.
    order = sorted(per_set, key=lambda sid: next(
        (s.get("release") or "") for s in sets if s["id"] == sid))
    interleaved = []
    for i in range(0, len(order), 2):
        interleaved.append(order[i])
        if i + 1 < len(order):
            interleaved.append(order[len(order) - 1 - i // 2] if False else order[i + 1])
    picked, seen = [], set()
    depth = 0
    while len(picked) < 1600 and depth < 40:
        progressed = False
        for sid in order:
            pool = per_set[sid]
            if depth < len(pool):
                progressed = True
                rank, c, img, sp = pool[depth]
                if c["id"] in seen:
                    continue
                seen.add(c["id"])
                picked.append([c["id"], c["name"], sp, img, sid, None])
                if len(picked) >= 1600:
                    break
        if not progressed:
            break
        depth += 1
    print("card pool", len(picked))
    assert len(picked) >= 1460, len(picked)
    picked = picked[:1520]
    with concurrent.futures.ThreadPoolExecutor(48) as ex:
        prices = list(ex.map(lambda c: fetch_price(c[0]), picked))
    for c, p in zip(picked, prices):
        c[5] = p
    priced = sum(1 for c in picked if c[5])
    print("priced", priced, "/", len(picked))
    return picked


# ---------------------------------------------------------------- evolutions
EVOLUTIONS = [
    ["Bulbasaur", "Ivysaur", "Venusaur"], ["Charmander", "Charmeleon", "Charizard"],
    ["Squirtle", "Wartortle", "Blastoise"], ["Caterpie", "Metapod", "Butterfree"],
    ["Weedle", "Kakuna", "Beedrill"], ["Pidgey", "Pidgeotto", "Pidgeot"],
    ["Rattata", "Raticate"], ["Spearow", "Fearow"], ["Ekans", "Arbok"],
    ["Pikachu", "Raichu"], ["Sandshrew", "Sandslash"], ["Nidoran♀", "Nidorina", "Nidoqueen"],
    ["Nidoran♂", "Nidorino", "Nidoking"], ["Clefairy", "Clefable"],
    ["Vulpix", "Ninetales"], ["Jigglypuff", "Wigglytuff"], ["Zubat", "Golbat", "Crobat"],
    ["Oddish", "Gloom", "Vileplume"], ["Paras", "Parasect"], ["Venonat", "Venomoth"],
    ["Diglett", "Dugtrio"], ["Meowth", "Persian"], ["Psyduck", "Golduck"],
    ["Mankey", "Primeape"], ["Growlithe", "Arcanine"], ["Poliwag", "Poliwhirl", "Poliwrath"],
    ["Abra", "Kadabra", "Alakazam"], ["Machop", "Machoke", "Machamp"],
    ["Bellsprout", "Weepinbell", "Victreebel"], ["Tentacool", "Tentacruel"],
    ["Geodude", "Graveler", "Golem"], ["Ponyta", "Rapidash"],
    ["Slowpoke", "Slowbro"], ["Magnemite", "Magneton", "Magnezone"],
    ["Farfetch'd", "Sirfetch'd"], ["Doduo", "Dodrio"], ["Seel", "Dewgong"],
    ["Grimer", "Muk"], ["Shellder", "Cloyster"], ["Gastly", "Haunter", "Gengar"],
    ["Onix", "Steelix"], ["Drowzee", "Hypno"], ["Krabby", "Kingler"],
    ["Voltorb", "Electrode"], ["Exeggcute", "Exeggutor"], ["Cubone", "Marowak"],
    ["Koffing", "Weezing"], ["Rhyhorn", "Rhydon", "Rhyperior"],
    ["Horsea", "Seadra", "Kingdra"], ["Goldeen", "Seaking"], ["Staryu", "Starmie"],
    ["Magikarp", "Gyarados"], ["Eevee", "Vaporeon"], ["Eevee", "Jolteon"],
    ["Eevee", "Flareon"], ["Eevee", "Espeon"], ["Eevee", "Umbreon"],
    ["Eevee", "Leafeon"], ["Eevee", "Glaceon"], ["Eevee", "Sylveon"],
    ["Porygon", "Porygon2", "Porygon-Z"], ["Omanyte", "Omastar"],
    ["Kabuto", "Kabutops"], ["Dratini", "Dragonair", "Dragonite"],
    ["Chikorita", "Bayleef", "Meganium"], ["Cyndaquil", "Quilava", "Typhlosion"],
    ["Totodile", "Croconaw", "Feraligatr"], ["Sentret", "Furret"],
    ["Hoothoot", "Noctowl"], ["Ledyba", "Ledian"], ["Spinarak", "Ariados"],
    ["Chinchou", "Lanturn"], ["Pichu", "Pikachu", "Raichu"], ["Cleffa", "Clefairy", "Clefable"],
    ["Igglybuff", "Jigglypuff", "Wigglytuff"], ["Togepi", "Togetic", "Togekiss"],
    ["Natu", "Xatu"], ["Mareep", "Flaaffy", "Ampharos"], ["Marill", "Azumarill"],
    ["Hoppip", "Skiploom", "Jumpluff"], ["Aipom", "Ambipom"], ["Sunkern", "Sunflora"],
    ["Yanma", "Yanmega"], ["Wooper", "Quagsire"], ["Murkrow", "Honchkrow"],
    ["Misdreavus", "Mismagius"], ["Pineco", "Forretress"], ["Gligar", "Gliscor"],
    ["Snubbull", "Granbull"], ["Sneasel", "Weavile"], ["Teddiursa", "Ursaring"],
    ["Slugma", "Magcargo"], ["Swinub", "Piloswine", "Mamoswine"],
    ["Remoraid", "Octillery"], ["Houndour", "Houndoom"], ["Phanpy", "Donphan"],
    ["Tyrogue", "Hitmonlee"], ["Tyrogue", "Hitmonchan"], ["Tyrogue", "Hitmontop"],
    ["Elekid", "Electabuzz", "Electivire"], ["Magby", "Magmar", "Magmortar"],
    ["Miltank"], ["Larvitar", "Pupitar", "Tyranitar"],
    ["Treecko", "Grovyle", "Sceptile"], ["Torchic", "Combusken", "Blaziken"],
    ["Mudkip", "Marshtomp", "Swampert"], ["Poochyena", "Mightyena"],
    ["Zigzagoon", "Linoone"], ["Wurmple", "Silcoon", "Beautifly"],
    ["Wurmple", "Cascoon", "Dustox"], ["Lotad", "Lombre", "Ludicolo"],
    ["Seedot", "Nuzleaf", "Shiftry"], ["Taillow", "Swellow"], ["Wingull", "Pelipper"],
    ["Ralts", "Kirlia", "Gardevoir"], ["Ralts", "Kirlia", "Gallade"],
    ["Surskit", "Masquerain"], ["Shroomish", "Breloom"], ["Slakoth", "Vigoroth", "Slaking"],
    ["Nincada", "Ninjask"], ["Whismur", "Loudred", "Exploud"], ["Makuhita", "Hariyama"],
    ["Azurill", "Marill", "Azumarill"], ["Skitty", "Delcatty"], ["Aron", "Lairon", "Aggron"],
    ["Meditite", "Medicham"], ["Electrike", "Manectric"], ["Budew", "Roselia", "Roserade"],
    ["Carvanha", "Sharpedo"], ["Wailmer", "Wailord"], ["Numel", "Camerupt"],
    ["Trapinch", "Vibrava", "Flygon"], ["Cacnea", "Cacturne"], ["Swablu", "Altaria"],
    ["Barboach", "Whiscash"], ["Corphish", "Crawdaunt"], ["Baltoy", "Claydol"],
    ["Lileep", "Cradily"], ["Anorith", "Armaldo"], ["Feebas", "Milotic"],
    ["Shuppet", "Banette"], ["Duskull", "Dusclops", "Dusknoir"],
    ["Tropius"], ["Chimecho"], ["Absol"], ["Snorunt", "Glalie"], ["Snorunt", "Froslass"],
    ["Spheal", "Sealeo", "Walrein"], ["Clamperl", "Huntail"], ["Clamperl", "Gorebyss"],
    ["Bagon", "Shelgon", "Salamence"], ["Beldum", "Metang", "Metagross"],
    ["Turtwig", "Grotle", "Torterra"], ["Chimchar", "Monferno", "Infernape"],
    ["Piplup", "Prinplup", "Empoleon"], ["Starly", "Staravia", "Staraptor"],
    ["Bidoof", "Bibarel"], ["Kricketot", "Kricketune"], ["Shinx", "Luxio", "Luxray"],
    ["Cranidos", "Rampardos"], ["Shieldon", "Bastiodon"], ["Burmy", "Wormadam"],
    ["Combee", "Vespiquen"], ["Pachirisu"], ["Buizel", "Floatzel"], ["Cherubi", "Cherrim"],
    ["Shellos", "Gastrodon"], ["Drifloon", "Drifblim"], ["Buneary", "Lopunny"],
    ["Glameow", "Purugly"], ["Stunky", "Skuntank"], ["Bronzor", "Bronzong"],
    ["Bonsly", "Sudowoodo"], ["Mime Jr.", "Mr. Mime"], ["Happiny", "Chansey", "Blissey"],
    ["Chatot"], ["Spiritomb"], ["Gible", "Gabite", "Garchomp"],
    ["Munchlax", "Snorlax"], ["Riolu", "Lucario"], ["Hippopotas", "Hippowdon"],
    ["Skorupi", "Drapion"], ["Croagunk", "Toxicroak"], ["Carnivine"],
    ["Finneon", "Lumineon"], ["Mantyke", "Mantine"], ["Snover", "Abomasnow"],
    ["Rotom"], ["Snivy", "Servine", "Serperior"], ["Tepig", "Pignite", "Emboar"],
    ["Oshawott", "Dewott", "Samurott"], ["Patrat", "Watchog"], ["Lillipup", "Herdier", "Stoutland"],
    ["Purrloin", "Liepard"], ["Pansage", "Simisage"], ["Pansear", "Simisear"],
    ["Panpour", "Simipour"], ["Munna", "Musharna"], ["Pidove", "Tranquill", "Unfezant"],
    ["Blitzle", "Zebstrika"], ["Roggenrola", "Boldore", "Gigalith"],
    ["Woobat", "Swoobat"], ["Drilbur", "Excadrill"], ["Audino"],
    ["Timburr", "Gurdurr", "Conkeldurr"], ["Tympole", "Palpitoad", "Seismitoad"],
    ["Sewaddle", "Swadloon", "Leavanny"], ["Venipede", "Whirlipede", "Scolipede"],
    ["Cottonee", "Whimsicott"], ["Petilil", "Lilligant"], ["Sandile", "Krokorok", "Krookodile"],
    ["Darumaka", "Darmanitan"], ["Dwebble", "Crustle"], ["Scraggy", "Scrafty"],
    ["Sigilyph"], ["Yamask", "Cofagrigus"], ["Tirtouga", "Carracosta"],
    ["Archen", "Archeops"], ["Trubbish", "Garbodor"], ["Zorua", "Zoroark"],
    ["Minccino", "Cinccino"], ["Gothita", "Gothorita", "Gothitelle"],
    ["Solosis", "Duosion", "Reuniclus"], ["Ducklett", "Swanna"],
    ["Vanillite", "Vanillish", "Vanilluxe"], ["Deerling", "Sawsbuck"],
    ["Emolga"], ["Karrablast", "Escavalier"], ["Foongus", "Amoonguss"],
    ["Frillish", "Jellicent"], ["Alomomola"], ["Joltik", "Galvantula"],
    ["Ferroseed", "Ferrothorn"], ["Klink", "Klang", "Klinklang"],
    ["Tynamo", "Eelektrik", "Eelektross"], ["Elgyem", "Beheeyem"],
    ["Litwick", "Lampent", "Chandelure"], ["Axew", "Fraxure", "Haxorus"],
    ["Cubchoo", "Beartic"], ["Cryogonal"], ["Shelmet", "Accelgor"],
    ["Stunfisk"], ["Mienfoo", "Mienshao"], ["Druddigon"], ["Golett", "Golurk"],
    ["Pawniard", "Bisharp", "Kingambit"], ["Bouffalant"], ["Rufflet", "Braviary"],
    ["Vullaby", "Mandibuzz"], ["Heatmor"], ["Durant"], ["Deino", "Zweilous", "Hydreigon"],
    ["Larvesta", "Volcarona"], ["Chespin", "Quilladin", "Chesnaught"],
    ["Fennekin", "Braixen", "Delphox"], ["Froakie", "Frogadier", "Greninja"],
    ["Bunnelby", "Diggersby"], ["Fletchling", "Fletchinder", "Talonflame"],
    ["Scatterbug", "Spewpa", "Vivillon"], ["Litleo", "Pyroar"],
    ["Flabébé", "Floette", "Florges"], ["Skiddo", "Gogoat"], ["Pancham", "Pangoro"],
    ["Furfrou"], ["Espurr", "Meowstic"], ["Honedge", "Doublade", "Aegislash"],
    ["Spritzee", "Aromatisse"], ["Swirlix", "Slurpuff"], ["Inkay", "Malamar"],
    ["Binacle", "Barbaracle"], ["Skrelp", "Dragalge"], ["Clauncher", "Clawitzer"],
    ["Helioptile", "Heliolisk"], ["Tyrunt", "Tyrantrum"], ["Amaura", "Aurorus"],
    ["Hawlucha"], ["Dedenne"], ["Carbink"], ["Goomy", "Sliggoo", "Goodra"],
    ["Klefki"], ["Phantump", "Trevenant"], ["Pumpkaboo", "Gourgeist"],
    ["Bergmite", "Avalugg"], ["Noibat", "Noivern"],
    ["Rowlet", "Dartrix", "Decidueye"], ["Litten", "Torracat", "Incineroar"],
    ["Popplio", "Brionne", "Primarina"], ["Pikipek", "Trumbeak", "Toucannon"],
    ["Yungoos", "Gumshoos"], ["Grubbin", "Charjabug", "Vikavolt"],
    ["Crabrawler", "Crabominable"], ["Oricorio"], ["Cutiefly", "Ribombee"],
    ["Rockruff", "Lycanroc"], ["Wishiwashi"], ["Mareanie", "Toxapex"],
    ["Mudbray", "Mudsdale"], ["Dewpider", "Araquanid"], ["Fomantis", "Lurantis"],
    ["Morelull", "Shiinotic"], ["Salandit", "Salazzle"], ["Stufful", "Bewear"],
    ["Bounsweet", "Steenee", "Tsareena"], ["Comfey"], ["Oranguru"], ["Passimian"],
    ["Wimpod", "Golisopod"], ["Sandygast", "Palossand"], ["Pyukumuku"],
    ["Type: Null", "Silvally"], ["Minior"], ["Komala"], ["Turtonator"],
    ["Togedemaru"], ["Mimikyu"], ["Bruxish"], ["Drampa"], ["Dhelmise"],
    ["Jangmo-o", "Hakamo-o", "Kommo-o"], ["Meltan", "Melmetal"],
    ["Grookey", "Thwackey", "Rillaboom"], ["Scorbunny", "Raboot", "Cinderace"],
    ["Sobble", "Drizzile", "Inteleon"], ["Skwovet", "Greedent"],
    ["Rookidee", "Corvisquire", "Corviknight"], ["Blipbug", "Dottler", "Orbeetle"],
    ["Nickit", "Thievul"], ["Gossifleur", "Eldegoss"], ["Wooloo", "Dubwool"],
    ["Chewtle", "Drednaw"], ["Yamper", "Boltund"], ["Rolycoly", "Carkol", "Coalossal"],
    ["Applin", "Flapple"], ["Applin", "Appletun"], ["Applin", "Dipplin", "Hydrapple"],
    ["Silicobra", "Sandaconda"], ["Cramorant"], ["Arrokuda", "Barraskewda"],
    ["Toxel", "Toxtricity"], ["Sizzlipede", "Centiskorch"], ["Clobbopus", "Grapploct"],
    ["Sinistea", "Polteageist"], ["Hatenna", "Hattrem", "Hatterene"],
    ["Impidimp", "Morgrem", "Grimmsnarl"], ["Obstagoon"], ["Perrserker"],
    ["Cursola"], ["Sirfetch'd"], ["Mr. Rime"], ["Runerigus"], ["Milcery", "Alcremie"],
    ["Falinks"], ["Pincurchin"], ["Snom", "Frosmoth"], ["Stonjourner"],
    ["Eiscue"], ["Indeedee"], ["Morpeko"], ["Cufant", "Copperajah"],
    ["Dracozolt"], ["Arctozolt"], ["Dracovish"], ["Arctovish"], ["Duraludon", "Archaludon"],
    ["Dreepy", "Drakloak", "Dragapult"], ["Kubfu", "Urshifu"],
    ["Sprigatito", "Floragato", "Meowscarada"], ["Fuecoco", "Crocalor", "Skeledirge"],
    ["Quaxly", "Quaxwell", "Quaquaval"], ["Lechonk", "Oinkologne"],
    ["Tarountula", "Spidops"], ["Nymble", "Lokix"], ["Pawmi", "Pawmo", "Pawmot"],
    ["Tandemaus", "Maushold"], ["Fidough", "Dachsbun"], ["Smoliv", "Dolliv", "Arboliva"],
    ["Squawkabilly"], ["Nacli", "Naclstack", "Garganacl"], ["Charcadet", "Armarouge"],
    ["Charcadet", "Ceruledge"], ["Tadbulb", "Bellibolt"], ["Wattrel", "Kilowattrel"],
    ["Maschiff", "Mabosstiff"], ["Shroodle", "Grafaiai"], ["Bramblin", "Brambleghast"],
    ["Toedscool", "Toedscruel"], ["Klawf"], ["Capsakid", "Scovillain"],
    ["Rellor", "Rabsca"], ["Flittle", "Espathra"], ["Tinkatink", "Tinkatuff", "Tinkaton"],
    ["Wiglett", "Wugtrio"], ["Bombirdier"], ["Finizen", "Palafin"],
    ["Varoom", "Revavroom"], ["Cyclizar"], ["Orthworm"], ["Glimmet", "Glimmora"],
    ["Greavard", "Houndstone"], ["Flamigo"], ["Cetoddle", "Cetitan"],
    ["Veluza"], ["Dondozo"], ["Tatsugiri"], ["Annihilape"], ["Clodsire"],
    ["Farigiraf"], ["Dudunsparce"], ["Kingambit"], ["Great Tusk"], ["Scream Tail"],
    ["Brute Bonnet"], ["Flutter Mane"], ["Slither Wing"], ["Sandy Shocks"],
    ["Iron Treads"], ["Iron Bundle"], ["Iron Hands"], ["Iron Jugulis"],
    ["Iron Moth"], ["Iron Thorns"], ["Frigibax", "Arctibax", "Baxcalibur"],
    ["Gimmighoul", "Gholdengo"], ["Wo-Chien"], ["Chien-Pao"], ["Ting-Lu"], ["Chi-Yu"],
    ["Roaring Moon"], ["Iron Valiant"], ["Koraidon"], ["Miraidon"],
    ["Walking Wake"], ["Iron Leaves"], ["Poltchageist", "Sinistcha"],
    ["Okidogi"], ["Munkidori"], ["Fezandipiti"], ["Ogerpon"],
    ["Archaludon"], ["Hydrapple"], ["Gouging Fire"], ["Raging Bolt"],
    ["Iron Boulder"], ["Iron Crown"], ["Terapagos"], ["Pecharunt"],
]
EVOLUTIONS = [c for c in EVOLUTIONS if len(c) >= 2]


def main():
    slugs, species = fetch_species()
    species_names = {s[0] for s in species}
    wordle = fetch_wordle(slugs)
    print("wordle answers", len(wordle["answers"]),
          "guesses", len(wordle["guesses"].split()))
    cards = fetch_cards(species_names)
    json.dump(wordle, open(f"{ROOT}/data/wordle.json", "w"))
    json.dump({"epoch": EPOCH, "species": species, "cards": cards,
               "evolutions": EVOLUTIONS},
              open(f"{ROOT}/data/arcade-data.json", "w"))
    print("species", len(species), "cards", len(cards),
          "evolutions", len(EVOLUTIONS))


if __name__ == "__main__":
    main()
