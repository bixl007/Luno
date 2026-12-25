def add_item(name, qty, stock={}):
    stock[name] = stock.get(name, 0) + qty
    return stock


def remove_empty(stock):
    for name in stock:
        if stock[name] == 0:
            del stock[name]
    return stock


def total_value(stock, prices):
    total = 0
    for name, qty in stock.items():
        total += qty * prices.get(name, 0)
    return total
