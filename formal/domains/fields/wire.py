"""Public vocabulary of the deliberately finite issue/field protocol (no expected outcomes)."""

KIND = {
    "Numeric": "number",
    "Choice": "select",
    "Textual": "text",
    "Calendar": "date",
    "UserRef": "user",
}
RAW = {
    "Blank": "",
    "Nullish": None,
    "ArrayChoice": ["amber"],
    "EmptyArray": [],
    "NumericPrefix": "21.5units",
    "Canonical": 7,
    "ChoiceA": "amber",
    "ChoiceB": "violet",
    "IsoDate": "2024-06-03",
    "ObjectValue": {"label": "sample"},
}
VALUE = {
    "EmptyText": "",
    "PrefixText": "21.5units",
    "NumberText": "7",
    "OptionA": "amber",
    "OptionB": "violet",
    "DateText": "2024-06-03",
    "ObjectText": "[object Object]",
}
QUERIES = [
    ("eq", ""),
    ("eq", "7"),
    ("eq", "21.5units"),
    ("gt", "7"),
    ("gte", "7"),
    ("lt", "7"),
    ("lte", "7"),
    ("eq", "violet"),
]
PROBES = [
    "EqEmpty",
    "EqSeven",
    "EqPrefix",
    "Above",
    "AtLeast",
    "Below",
    "AtMost",
    "EqViolet",
]
