"""Short display names for the native daily workbook."""

from collections import Counter


def display_reason(value):
    if value[:3].casefold() == 'cn_':
        return value[3:] or value
    return value


def reason_labels(values):
    """Keep distinct source reasons distinguishable in a report section."""
    captions = {value: display_reason(value) for value in values}
    counts = Counter(caption.casefold() for caption in captions.values())
    originals = {raw.casefold() for raw in captions}
    return {raw: caption if counts[caption.casefold()] == 1 and caption.casefold() not in originals else raw
            for raw, caption in captions.items()}
