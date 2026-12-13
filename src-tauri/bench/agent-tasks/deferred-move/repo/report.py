from parse import parse_rows


def summary(text):
    return len(parse_rows(text))
