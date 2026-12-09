def paginate(rows, size):
    """Split rows into pages of `size`; the last page may be shorter."""
    return [rows[i:i + size] for i in range(0, len(rows), size)]
